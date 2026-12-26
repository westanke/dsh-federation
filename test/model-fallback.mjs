/**
 * 默认模型多选 + 故障回退验证（用户 2026-12-21 需求）。
 *   1. modelChain 按顺序：A 模型级失败（create 抛错 / whenIdle runtime-error / 空正文）→ 自动用 B
 *   2. **同会话切换**（用户 2026-12-21 追加）：回退复用已建 agent，用 agent.model.select() 切模型，
 *      不重新 create 新会话；create 失败（无 agent 可复用）才用同一 sessionId 重建。
 *   3. 不回退：timeout / cancelled / 显式 sessionId 续接 / 单次显式 params 覆盖
 *   4. 全部失败返回最后一个错误码；只回固定码不回显路径
 *   5. 失败尝试不 emit，无重复正文
 *   6. /federation/models 端点：按 provider 分组返回；可选服务缺席时 available=false 降级
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createAgentExecutor } from '../host/executor.js'
import { apply } from '../index.js'

const assistantEvent = text => ({ data: { type: 'assistant/message', message: { content: [{ type: 'text', text }] } } })

/**
 * 构造一个按 model 决定行为的 mock ctx。
 * agent 带 model.select()：切换后 whenIdle / ownEvents 按新模型决定行为（模拟内核会话投影）。
 * @param behavior Map<model, 'ok'|'create-fail'|'runtime-fail'|'timeout'|'empty'>
 */
function makeCtx(behavior, traces) {
  return {
    logger: { info() {}, warn() {}, error() {} },
    agentLoop: {
      async create(id, options) {
        const model = options.model || '(host-default)'
        traces.creates.push({ id, model, provider: options.provider, effort: options.reasoningEffort })
        const mode = behavior.get(model) ?? 'ok'
        if (mode === 'create-fail') throw new Error('model not found at /secret/host/path')
        let current = model
        const modeOf = () => behavior.get(current) ?? 'ok'
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id,
          model: {
            select(sel) {
              traces.selects.push({ id, model: sel.model, provider: sel.provider })
              current = sel.model
            },
          },
          followup() {},
          async whenIdle() {
            const m = modeOf()
            if (m === 'runtime-fail') throw new Error('provider error /secret/path')
            if (m === 'timeout') throw new Error('agent-timeout')
          },
          abort() {},
          session: { ownEvents() {
            if (modeOf() === 'unknown-model') return [{ type: 'turn/end', data: {
              reason: { kind: 'error', error: { code: 'UNKNOWN_MODEL',
                message: 'pi-ai provider "workbuddy" has no configured model "hy4flash-free"' } },
            } }]
            return modeOf() === 'empty' ? [] : [assistantEvent('OK:' + current)]
          } },
        }
      },
      abort() {},
    },
  }
}

async function runCase(name, behavior, chain, params, expect) {
  const traces = { creates: [], selects: [] }
  const exec = createAgentExecutor(makeCtx(behavior, traces), {
    provider: 'default-p', model: 'default-m', modelChain: chain,
  })
  const chunks = []
  const outcome = await exec.run(
    { callId: 'c-' + name, capability: 'agent', params: { prompt: 'task', ...params } },
    ev => chunks.push(ev),
  )
  assert.equal(outcome.ok, expect.ok, `${name}: ok 不符`)
  if (expect.code) assert.equal(outcome.code, expect.code, `${name}: code 不符`)
  if (expect.creates) {
    assert.deepEqual(traces.creates.map(c => c.model), expect.creates, `${name}: 创建顺序不符`)
  }
  if (expect.selects) {
    assert.deepEqual(traces.selects.map(c => c.model), expect.selects, `${name}: 模型切换顺序不符`)
  }
  if (expect.fallbackUsed === true) assert.equal(outcome.result.fallbackUsed, true, `${name}: 应标记回退`)
  if (expect.fallbackUsed === false) assert.equal(outcome.result?.fallbackUsed, undefined, `${name}: 不应标记回退`)
  if (expect.text) assert.equal(outcome.result.text, expect.text, `${name}: 结果正文不符`)
  if (expect.singleChunk !== undefined) assert.equal(chunks.length, expect.singleChunk, `${name}: emit 次数不符`)
  // 同会话铁律：所有 create / select 的 sessionId 必须一致（不新开会话）
  const ids = new Set([
    ...traces.creates.map(c => c.id),
    ...traces.selects.map(c => c.id),
  ])
  assert.equal(ids.size, 1, `${name}: 所有尝试应在同一会话，实际 sessionId 集合=${[...ids]}`)
  if (expect.ok) assert.equal(outcome.result?.sameSession, true, `${name}: 回执应标 sameSession`)
  return { traces, chunks, outcome }
}

async function testFallback() {
  const chain = [
    { provider: 'p1', model: 'A', reasoningEffort: 'high' },
    { provider: 'p2', model: 'B' },
    { provider: 'p3', model: 'C' },
  ]

  // A create 失败（无 agent 可复用）→ 用同一 sessionId 重建 B；没有 select 记录
  await runCase('create-fail',
    new Map([['A', 'create-fail']]), chain, {},
    { ok: true, creates: ['A', 'B'], selects: [], text: 'OK:B', fallbackUsed: true, singleChunk: 1 })

  // A 运行时失败 → 复用 agent，select 切 B，create 只 1 次（同会话）
  const r1 = await runCase('runtime-fail',
    new Map([['A', 'runtime-fail']]), chain, {},
    { ok: true, creates: ['A'], selects: ['B'], text: 'OK:B', fallbackUsed: true, singleChunk: 1 })
  assert.deepEqual(r1.outcome.result.modelSwitches.map(s => s.model), ['B'], '应记录同会话模型切换')

  // A 运行时失败 → B 也运行时失败 → C 成功；连续两次 select，create 仍只 1 次
  await runCase('chain-2-fails',
    new Map([['A', 'runtime-fail'], ['B', 'runtime-fail']]), chain, {},
    { ok: true, creates: ['A'], selects: ['B', 'C'], text: 'OK:C', fallbackUsed: true, singleChunk: 1 })

  // A 空正文 → B 成功
  await runCase('empty-body',
    new Map([['A', 'empty']]), chain, {},
    { ok: true, creates: ['A'], selects: ['B'], text: 'OK:B' })

  // 全部失败 → 最后一个错误码（固定码，不回显路径）
  await runCase('all-fail',
    new Map([['A', 'runtime-fail'], ['B', 'runtime-fail'], ['C', 'runtime-fail']]), chain, {},
    { ok: false, code: 'runtime-error', creates: ['A'], selects: ['B', 'C'] })

  console.log('PASS 模型回退：create失败/运行时失败/空正文按序回退，同会话切模型不新建会话')
}

async function testNoFallback() {
  const chain = [
    { provider: 'p1', model: 'A' },
    { provider: 'p2', model: 'B' },
  ]

  // timeout 不回退（只尝试 A）
  await runCase('timeout',
    new Map([['A', 'timeout']]), chain, {},
    { ok: false, code: 'timeout', creates: ['A'], selects: [], singleChunk: 0 })

  // 显式 sessionId 续接：只用第 1 个候选，即使失败也不回退
  const r = await runCase('resume',
    new Map([['A', 'runtime-fail']]), chain, { sessionId: 'sess-1' },
    { ok: false, code: 'runtime-error', creates: ['A'], selects: [] })
  // 派活会话强制 fed- 前缀（防显式 sessionId 绕过工具层守卫），续接仍保留原 id 语义
  assert.equal(r.traces.creates[0].id, 'fed-sess-1', '续接应保留原 id 并强制 fed- 前缀')

  // 续接会话 + 首候选 UNKNOWN_MODEL（跨主机 modelChain 不一致）→ 同会话切下一个模型
  await runCase('resume-unknown-model',
    new Map([['A', 'unknown-model']]), chain, { sessionId: 'sess-unknown' },
    { ok: true, creates: ['A'], selects: ['B'], text: 'OK:B', fallbackUsed: true, singleChunk: 1 })

  // 单次显式 params.model 覆盖：只用该模型，不读链
  await runCase('explicit',
    new Map([['A', 'runtime-fail']]), chain, { model: 'A' },
    { ok: false, code: 'runtime-error', creates: ['A'], selects: [], fallbackUsed: false })

  // cancelled 不回退
  const traces = { creates: [], selects: [] }
  const exec = createAgentExecutor(makeCtx(new Map(), traces), { modelChain: chain })
  const outcome = await exec.run(
    { callId: 'cancel', capability: 'agent', params: { prompt: 'task' } },
    () => {},
    { aborted: true },
  )
  assert.equal(outcome.code, 'cancelled')
  assert.equal(traces.creates.length, 0, '取消时不创建 agent')

  console.log('PASS 不回退：timeout/cancelled/显式 sessionId/单次显式模型覆盖')
}

function mockRes() {
  return { statusCode: 0, body: '', writeHead(c) { this.statusCode = c }, end(c) { if (c) this.body += c; this.ended = true } }
}
function mockReq(url, body) {
  const req = new EventEmitter()
  req.url = url
  req.method = body === undefined ? 'GET' : 'POST'
  process.nextTick(() => {
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  return req
}
async function call(routes, path, body) {
  const handler = routes.get(path.split('?')[0])
  assert.ok(handler, `未注册 ${path}`)
  const res = mockRes()
  await handler(mockReq(path, body), res)
  return JSON.parse(res.body || '{}')
}

async function testModelsEndpoint() {
  const routes = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(handler) { handler(); return () => {} },
    inject(deps, handler) {
      return handler({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } })
    },
    get(key) {
      if (key === 'modelController') return {
        async catalog() {
          return {
            default: { provider: 'p1', model: 'A' },
            routableProviders: ['p1', 'p2'],
            groups: [
              { id: 'p1', name: 'Provider One', models: [{ id: 'A', name: 'Alpha' }, { id: 'A2', name: 'Alpha 2' }] },
              { id: 'p2', name: 'Provider Two', models: [{ id: 'B', name: 'Beta' }] },
            ],
            failures: [],
          }
        },
      }
      return undefined
    },
    agentLoop: { async create() { throw new Error('unused') }, abort() {} },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
  // 不传 peerId：config effect（含 /federation/models）在 daemon 早退之前注册，
  // daemon 不启动，测试进程可干净退出（见 AGENTS 坑位「测试 daemon 不 dispose」）。
  apply(ctx, {})

  const d = await call(routes, '/federation/models')
  assert.equal(d.available, true)
  assert.equal(d.groups.length, 2)
  assert.equal(d.groups[0].name, 'Provider One')
  assert.deepEqual(d.groups[0].models.map(m => m.id), ['A', 'A2'])
  assert.deepEqual(d.default, { provider: 'p1', model: 'A' })

  // 缺席 modelController → available=false 降级（不崩）
  const routes2 = new Map()
  const ctx2 = {
    logger: { info() {}, warn() {} },
    effect(handler) { handler(); return () => {} },
    inject(deps, handler) { return handler({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }) },
    get() { return undefined },
    agentLoop: { async create() { throw new Error('unused') }, abort() {} },
    webServer: { register({ path, handler }) { routes2.set(path, handler); return () => routes2.delete(path) } },
  }
  apply(ctx2, {})
  const d2 = await call(routes2, '/federation/models')
  assert.equal(d2.available, false)
  assert.deepEqual(d2.groups, [])

  console.log('PASS /federation/models：按 provider 分组、缺席降级不崩')
}

// config 回显 modelChain + 白名单校验
async function testConfigChain() {
  const routes = new Map()
  const chain = [{ provider: 'p1', model: 'A' }, { provider: 'p2', model: 'B', reasoningEffort: 'low' }]
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(handler) { handler(); return () => {} },
    inject(deps, handler) { return handler({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }) },
    get(key) { return key === 'configEditor' ? { edit: async () => {} } : undefined },
    fiber: { entry: 'federation-panel' },
    agentLoop: { async create() { throw new Error('unused') }, abort() {} },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
  apply(ctx, { modelChain: chain })

  const cfg = await call(routes, '/federation/config')
  assert.deepEqual(cfg.editable.modelChain, chain, 'config 应回显 modelChain')

  // 非法链（缺 model）应被白名单拒绝
  const bad = await call(routes, '/federation/config/save', { modelChain: [{ provider: 'p' }] })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'invalid-params')
  assert.equal(bad.field, 'modelChain')

  console.log('PASS 配置：modelChain 回显与白名单校验')
}

async function main() {
  await testFallback()
  await testNoFallback()
  await testModelsEndpoint()
  await testConfigChain()
  console.log('PASS 模型多选与回退全项')
}

main().catch(err => { console.error('FAIL', err); process.exitCode = 1 })
