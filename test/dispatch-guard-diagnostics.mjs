import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { installFedExecutionGuards } from '../host/executor.js'
import { createAgentExecutor } from '../host/executor.js'
import { FederationDaemon } from '../host/daemon.js'
import { createLoopbackHub } from '../host/transport.js'
import { ADVERTISED_CAPABILITIES, DISPATCH_GUARD_CAPABILITY } from '../host/capabilities.js'

const src = file => readFileSync(new URL(file, import.meta.url), 'utf8')

// ── 1：installFedExecutionGuards 探测结果可见，不吞掉缺席原因 ──
{
  const withRestrict = installFedExecutionGuards({
    ctx: { tools: { restrict: () => {}, guard: () => {} } },
  }, 'read-only')
  assert.equal(withRestrict.installed, true)
  assert.deepEqual(withRestrict.probe, { restrict: true, guard: true })

  const guardOnly = installFedExecutionGuards({
    ctx: { tools: { guard: () => {} } },
  }, 'full')
  assert.equal(guardOnly.installed, true)
  assert.equal(guardOnly.reason, 'tools.guard fallback')
  assert.deepEqual(guardOnly.probe, { restrict: false, guard: true })

  const degraded = installFedExecutionGuards({ ctx: {} }, 'full')
  assert.equal(degraded.degraded, true)
  assert.equal(degraded.reason, 'tools.restrict and tools.guard unavailable')
  assert.deepEqual(degraded.probe, { restrict: false, guard: false })

  const allowed = installFedExecutionGuards({ ctx: {} }, 'full', { allowGuardDegradation: true })
  assert.equal(allowed.reason, 'tools.restrict and tools.guard unavailable (allowed)')
}
console.log('PASS 守卫安装探测三态与 reason 原文')

// ── 2：执行器降级时同步上报内存状态，fail-closed 回执带可读原因 ──
{
  const states = []
  const failures = []
  const ctx = {
    get: () => undefined,
    agentLoop: { create: async () => ({ id: 'fed-probe', ctx: {} }) },
  }
  const ex = createAgentExecutor(ctx, {
    onGuardState: s => states.push(s),
    onGuardFailure: (event, detail) => failures.push({ event, detail }),
    allowGuardDegradation: false,
  })
  const res = await ex.run({ capability: 'agent', callId: 'c1', params: { prompt: 'hi' } }, () => {})
  assert.equal(res.ok, false)
  assert.equal(res.code, 'capability-forbidden')
  assert.match(res.detail, /tools\.restrict and tools\.guard unavailable/)
  assert.match(res.detail, /allowGuardDegradation/)
  assert.equal(states.length, 1)
  assert.equal(states[0].degraded, true)
  assert.deepEqual(states[0].probe, { restrict: false, guard: false })
  assert.equal(failures.length, 1)
  assert.equal(failures[0].event, 'fed-guard-degraded')
}
console.log('PASS onGuardState 内存状态 + fail-closed 回执 detail')

// ── 3：daemon hello 能力位按内核探测装配，动态更新后心跳帧同步刷新 ──
{
  const hub = createLoopbackHub()
  const caps = ADVERTISED_CAPABILITIES.filter(c => c !== DISPATCH_GUARD_CAPABILITY)
  const d = new FederationDaemon({
    identity: { id: 'D', name: 'D' },
    transport: hub.transport('D'),
    advertisedCapabilities: caps,
  })
  assert.equal(d.buildHello().capabilities.includes(DISPATCH_GUARD_CAPABILITY), false)
  const changed = d.updateAdvertisedCapabilities(ADVERTISED_CAPABILITIES.slice())
  assert.equal(changed, true)
  assert.equal(d.buildHello().capabilities.includes(DISPATCH_GUARD_CAPABILITY), true)
  assert.equal(d.identity.capabilities, undefined, '未启动不改 identity')
  assert.equal(d.updateAdvertisedCapabilities(ADVERTISED_CAPABILITIES.slice()), false, '幂等')
  const d2 = new FederationDaemon({ identity: { id: 'E', name: 'E' }, transport: hub.transport('E') })
  assert.equal(d2.buildHello().capabilities.includes(DISPATCH_GUARD_CAPABILITY), true, '默认全集')
}
console.log('PASS hello 能力位装配与动态更新')

// ── 4：诊断面不把审计落盘当成唯一数据源 ──
{
  const indexSrc = src('../index.js')
  assert.match(indexSrc, /const kernelGuardProbe/)
  assert.match(indexSrc, /const onGuardState = state =>/)
  assert.match(indexSrc, /dispatchGuardMissing\(peerCaps\)/)
  assert.match(indexSrc, /if \(guardState\.degraded === true \|\| degradedCount > 0\)/)
  assert.match(indexSrc, /let dispatchGuardReady = true/)
  assert.match(indexSrc, /const ready = allowGuardDegradation \|\| state\.installed === true/)
  assert.match(indexSrc, /daemon\.updateAdvertisedCapabilities\(capabilitiesForGuard\(ready\)\)/)
  assert.match(src('../host/daemon.js'), /typeof result\.detail === 'string'/)
}
console.log('PASS 诊断与回执装配检查')

// ── 5：cordis 式 ctx 读未注入属性抛错，不得导致 apply 崩溃 ──
{
  const routes = new Map()
  const disposers = []
  const cordisCtx = {
    get(name) { return name === 'tools' ? { restrict() {}, guard() {} } : undefined },
    get tools() { throw new Error('cannot get property "tools" without inject') },
    logger: { info() {}, warn() {}, error() {} },
    effect(h) { const off = h(); disposers.push(off); return off },
    inject(_deps, h) {
      const off = h({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } })
      disposers.push(off)
      return off
    },
    on() { return () => {} },
    agentLoop: { async create(id) { return { id, followup() {}, async whenIdle() {} } } },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
  apply(cordisCtx, {
    peerId: 'CORDIS-PROBE', transportMode: 'direct', listenHost: '127.0.0.1', listenPort: 0,
    auditLogDir: '', invokeStoreDir: 'none',
  })
  const handler = routes.get('/federation/diagnostics')
  assert.ok(handler, '诊断路由必须可达')
  const req = Object.assign(new EventEmitter(), { url: '/federation/diagnostics', method: 'GET' })
  let body = ''
  const res = {
    writeHead() {},
    write(c) { body += c },
    end(c) { if (c) body += c },
  }
  process.nextTick(() => req.emit('end'))
  await handler(req, res)
  const diag = JSON.parse(body)
  const guard = diag.checks.find(c => c.name === 'dispatchGuard')
  assert.ok(guard, 'dispatchGuard 检查项存在')
  assert.match(guard.message, /内核探测 restrict=有 \/ guard=有/)
  for (const off of disposers) { try { await off?.() } catch { /* 忽略 */ } }
}
console.log('PASS cordis 未注入 tools 属性不崩溃且探测经 ctx.get 生效')

// ── 6：cordis 宿主沙箱（只暴露 register/schemas/get）不得造成 dispatch-guard-v1 自锁 ──
{
  const routes = new Map()
  const disposers = []
  const sandboxCtx = {
    get(name) {
      if (name === 'tools') return { register() {}, schemas: () => [], get: () => undefined }
      return undefined
    },
    get tools() { throw new Error('cannot get property "tools" without inject') },
    logger: { info() {}, warn() {}, error() {} },
    effect(h) { const off = h(); disposers.push(off); return off },
    inject(_deps, h) {
      const off = h({ systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } })
      disposers.push(off)
      return off
    },
    on() { return () => {} },
    agentLoop: { async create(id) { return { id, followup() {}, async whenIdle() {} } } },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
  apply(sandboxCtx, {
    peerId: 'SANDBOX-PROBE', transportMode: 'direct', listenHost: '127.0.0.1', listenPort: 0,
    auditLogDir: '', invokeStoreDir: 'none',
  })
  const call = async path => {
    const req = Object.assign(new EventEmitter(), { url: path, method: 'GET' })
    let body = ''
    const res = { writeHead() {}, write(c) { body += c }, end(c) { if (c) body += c } }
    process.nextTick(() => req.emit('end'))
    await routes.get(path)(req, res)
    return JSON.parse(body)
  }
  const peers = await call('/federation/peers')
  assert.ok(peers.self.capabilities.includes(DISPATCH_GUARD_CAPABILITY),
    '宿主沙箱不暴露 restrict/guard 时仍宣告 dispatch-guard-v1，不形成双向自锁')
  const diag = await call('/federation/diagnostics')
  const guard = diag.checks.find(c => c.name === 'dispatchGuard')
  assert.equal(guard.level, 'ok', '诊断不误报守卫不可用')
  assert.match(guard.message, /agent\.ctx\.tools/, '诊断说明执行期守卫来源')
  for (const off of disposers) { try { await off?.() } catch { /* 忽略 */ } }
}
console.log('PASS cordis 宿主沙箱下 dispatch-guard-v1 不自锁')

// ── 7：restrict/guard 调用抛错时记录脱敏异常，区分「缺席」与「调用失败」 ──
{
  const winPath = 'C:\\Users\\Administrator\\.dsh\\profiles\\web\\node_modules\\dsh-federation\\host\\executor.js'
  const unixPath = '/home/wangke/.dsh/profiles/web/node_modules/dsh-federation/index.js'
  const thrown = installFedExecutionGuards({
    ctx: {
      tools: {
        restrict() { throw new Error(`cannot get property "run_code" at ${winPath}`) },
        guard() { throw new Error(`guard failed at ${unixPath}`) },
      },
    },
  }, 'full')
  assert.equal(thrown.degraded, true)
  assert.equal(thrown.reason, 'tools.restrict and tools.guard unavailable', '固定 reason 不变')
  assert.deepEqual(thrown.probe, { restrict: true, guard: true }, '探测仍反映工具存在')
  assert.equal(thrown.diagnostics.length, 2)
  assert.match(thrown.diagnostics[0], /^restrict-threw: cannot get property "run_code" at <path>$/)
  assert.match(thrown.diagnostics[1], /^guard-threw: guard failed at <path>$/)
  for (const item of thrown.diagnostics) {
    assert.equal(item.includes('C:\\'), false, '异常摘要不回显 Windows 路径')
    assert.equal(item.includes('/home/'), false, '异常摘要不回显 Unix 路径')
  }

  const states = []
  const failures = []
  const ctx = {
    get: () => undefined,
    agentLoop: {
      create: async () => ({
        id: 'fed-diag',
        ctx: {
          tools: {
            restrict() { throw new Error(`restrict denied at ${winPath}`) },
            guard() { throw new Error(`guard denied at ${unixPath}`) },
          },
        },
      }),
    },
  }
  const ex = createAgentExecutor(ctx, {
    onGuardState: s => states.push(s),
    onGuardFailure: (event, detail) => failures.push({ event, detail }),
    allowGuardDegradation: false,
  })
  const res = await ex.run({ capability: 'agent', callId: 'c-diag', params: { prompt: 'hi' } }, () => {})
  assert.equal(res.ok, false)
  assert.equal(res.code, 'capability-forbidden')
  assert.match(res.detail, /restrict-threw: restrict denied at <path>/)
  assert.match(res.detail, /guard-threw: guard denied at <path>/)
  assert.ok(res.detail.length <= 400, '失败 detail 不超 400 字')
  assert.equal(res.detail.includes('C:\\'), false)
  assert.equal(res.detail.includes('/home/'), false)
  assert.equal(states.length, 1)
  assert.equal(states[0].degraded, true)
  assert.equal(states[0].diagnostics.length, 2)
  assert.equal(failures[0].event, 'fed-guard-degraded')
  assert.equal(failures[0].detail.diagnostics.length, 2)
}
console.log('PASS 守卫调用异常脱敏归因与回执透传')

// ── 8：对端 invoke-done 的 detail 必须透传到派活方回执与结果表 ──
{
  const hub = createLoopbackHub()
  const d = new FederationDaemon({ identity: { id: 'A', name: 'A' }, transport: hub.transport('A') })
  let resolved = null
  d.pending.set('c-detail', { target: 'B', resolve: value => { resolved = value } })
  await d.onEnvelope('B', {
    v: 1, t: 'invoke-done', from: 'B', callId: 'c-detail', ok: false,
    code: 'capability-forbidden',
    detail: '派活会话硬守卫不可用：tools.restrict and tools.guard unavailable（restrict-threw: <path>）',
  })
  assert.ok(resolved, 'invoke-done 必须结算 pending')
  assert.equal(resolved.code, 'capability-forbidden')
  assert.match(resolved.detail, /restrict-threw: <path>/, '对端失败 detail 不得在派活方被丢弃')
  const indexSrc = src('../index.js')
  assert.match(indexSrc, /detail: \{ type: 'string' \}/, 'federation_dispatch 输出 schema 含 detail')
  assert.match(indexSrc, /\[失败原因\] \$\{value\.detail\}/, '失败回执渲染失败原因')
  assert.match(indexSrc, /String\(r\.text \?\? ''\) \|\| String\(r\.detail \?\? ''\)/, 'federation_result 回退展示 detail')
  // 2026-12-26：invoke() 的失败 entry 与 return 两处此前丢 result.detail，形成假绿。
  const invokeBlock = indexSrc.slice(indexSrc.indexOf('const invoke = async'), indexSrc.indexOf('// ---- 把联邦成员引进 prompt'))
  assert.equal((invokeBlock.match(/\.\.\.\(typeof result\.detail === 'string' \? \{ detail: result\.detail \} : \{\}\)/g) || []).length,
    2, 'invoke() 失败 entry 与 !ok return 两处都必须带 result.detail')
  const daemonSrc = src('../host/daemon.js')
  assert.match(daemonSrc, /typeof framed\.detail === 'string'/, 'daemon 接收 invoke-done 透传 detail')
}
console.log('PASS 对端失败 detail 透传至派活回执与结果表')

// ── 9：审计必须保留脱敏 diagnostics，否则守卫异常在落盘层丢失（2026-12-26 取证） ──
{
  const dir = mkdtempSync(join(process.cwd(), '.fed-audit-diag-'))
  try {
    const { AuditLog } = await import('../host/audit-log.js')
    const log = new AuditLog({ dir })
    assert.equal(log.record('fed-guard-degraded', {
      reason: 'tools.restrict and tools.guard unavailable',
      diagnostics: ['restrict-threw: <path>'],
    }), true)
    const rows = log.read({ event: 'fed-guard-degraded' })
    assert.equal(rows.length, 1)
    assert.deepEqual(rows[0].diagnostics, ['restrict-threw: <path>'],
      '审计行必须保留脱敏 diagnostics，供跨主机守卫失败取证')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
console.log('PASS 审计保留守卫 diagnostics')

// ── 10：守卫方法必须保留 receiver（0.0.34 解构裸调导致 this===undefined 双向自锁） ──
{
  const calls = []
  const tools = {
    ctx: { scope: 'fed-agent' },
    guards: [],
    restrict(filter) {
      if (!this || !this.ctx) throw new TypeError("Cannot read properties of undefined (reading 'ctx')")
      calls.push({ kind: 'restrict', deny: filter.deny })
    },
    guard(fn) {
      if (!this || !this.guards) throw new TypeError("Cannot read properties of undefined (reading 'guards')")
      this.guards.push(fn)
      calls.push({ kind: 'guard' })
    },
  }
  const agent = { ctx: { tools, systemPrompt: { section: () => {} } } }
  const g = installFedExecutionGuards(agent, 'full')
  assert.equal(g.installed, true, '保留 receiver 后守卫应安装成功')
  assert.equal(g.degraded, false)
  assert.deepEqual(g.diagnostics, [], '不得有 restrict-threw / guard-threw')
  assert.equal(calls.length, 2, 'restrict 与 guard 都应被调用')
  const denied = tools.guards[0]({ name: 'federation_dispatch' })
  assert.match(denied, /tool denied by allowedEffects/, 'guard 应硬拒禁单工具')
  assert.equal(tools.guards[0]({ name: 'bash' }), undefined, 'guard 对非禁单工具放行')
}
console.log('PASS 守卫方法保留 receiver（不复现 this===undefined）')

// ── 11：executor create/run 异常必须带脱敏 detail，不得裸 runtime-error（2026-12-26） ──
{
  const ctx = {
    logger: { info() {}, warn() {} },
    effect: () => () => {},
    inject: () => () => {},
    agentLoop: {
      async create() { throw new Error('spawn ENOENT /home/wangke/.dsh/sessions/abc1234567890123456789012345678') },
    },
  }
  const exec = createAgentExecutor(ctx, { provider: 'p', model: 'm' })
  const out = await exec.run({ callId: 'e-create', capability: 'agent', params: { prompt: 'hi' } }, () => {})
  assert.equal(out.ok, false)
  assert.equal(out.code, 'runtime-error')
  assert.match(out.detail, /^agent-create-failed: /, 'create 失败必须带归因 detail')
  assert.ok(!out.detail.includes('/home/wangke'), 'detail 不得回显宿主绝对路径')
  const execSrc = src('../host/executor.js')
  assert.ok(execSrc.includes('empty-assistant-text'), '空正文也应有固定 detail')
  assert.ok(execSrc.includes('empty-assistant-text: events='), '空正文 detail 应带事件摘要供取证')
  assert.ok(execSrc.includes('turn/end') && execSrc.includes('data?.reason'), '空正文 detail 应带 turn/end.reason 脱敏摘要')
  assert.ok(execSrc.includes('agent-run-failed:'), 'run 失败也应有脱敏 detail')
}
console.log('PASS executor 异常脱敏 detail 透传')

// ── 12：daemon onInvoke 异常不得裸 runtime-error，须带脱敏 detail（2026-12-26） ──
{
  const sent = []
  const daemon = new FederationDaemon({
    identity: { id: 'A', name: 'A' },
    transport: { send: async (_to, env) => { sent.push(env) }, knownPeers: () => ['B'] },
    executor: { run: async () => { throw new Error('boom /home/wangke/.dsh/secret-1234567890123456789012345678') } },
  })
  await daemon.onInvoke('B', { callId: 'c-internal', capability: 'agent', params: { prompt: 'hi' } })
  const done = sent.find(e => e.t === 'invoke-done' && e.callId === 'c-internal')
  assert.ok(done, 'onInvoke 异常必须回 invoke-done')
  assert.equal(done.code, 'runtime-error')
  assert.match(done.detail || '', /^invoke-internal-error: /, 'daemon 内部异常必须带归因 detail')
  assert.ok(!done.detail.includes('/home/wangke'), 'detail 不得回显宿主绝对路径')
}
console.log('PASS daemon onInvoke 异常脱敏 detail 透传')

// ── 13：autoResumeSession 复用已存在 session 时降级新建同前缀会话（2026-12-26） ──
{
  const created = []
  const ctx = {
    logger: { info() {}, warn() {} },
    effect: () => () => {},
    inject: () => () => {},
    agentLoop: {
      async create(id) {
        created.push(id)
        if (created.length === 1) throw new Error(`session "${id}" already exists`)
        return {
          id,
          ctx: { tools: { restrict() {}, guard() {} }, systemPrompt: { section: () => {} } },
          followup() {}, async whenIdle() {}, abort() {},
          session: { ownEvents() { return [
            { type: 'assistant/message', seq: 1, data: { turn: 1, step: 1,
              message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } } },
          ] } },
        }
      },
    },
  }
  const exec = createAgentExecutor(ctx, { provider: 'p', model: 'm' })
  const out = await exec.run({ callId: 'e-already', capability: 'agent',
    params: { prompt: 'hi', sessionId: 'fed-existing' } }, () => {})
  assert.equal(out.ok, true, 'session already exists 应降级新建而非 runtime-error')
  assert.equal(created.length, 2)
  assert.match(out.result.sessionId, /^fed-[0-9a-f-]{36}$/, '降级会话仍须带 fed- 前缀')
  assert.notEqual(out.result.sessionId, 'fed-existing')
  assert.equal(out.result.sessionRecreated, true)
}
console.log('PASS session already exists 降级新建')

console.log('dispatch-guard-diagnostics: all assertions passed')
