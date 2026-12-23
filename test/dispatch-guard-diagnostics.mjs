import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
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

console.log('dispatch-guard-diagnostics: all assertions passed')
