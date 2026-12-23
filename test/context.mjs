/**
 * 会话上下文 + 默认模型调整验证：
 *   1. buildContextText / safeSessionId 单测（条数/字符上限、角色、非法 ID）
 *   2. executor：sessionId 续接、context 注入、模型默认与单次覆盖
 *   3. REST：/model 运行时调整、诊断显示、SSE done 带模型/会话/上下文长度
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { apply } from '../index.js'
import { createAgentExecutor, buildContextText, safeSessionId, rememberSessionVia } from '../host/executor.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

function mockRes() {
  return {
    statusCode: 0, body: '',
    writeHead(code) { this.statusCode = code },
    write(chunk) { this.body += chunk },
    end(chunk) { if (chunk) this.body += chunk; this.ended = true },
  }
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
function parseSSE(body) {
  return body.split('\n\n').filter(p => p.trim()).map(p => {
    const line = p.split('\n').find(l => l.startsWith('data: '))
    return line ? JSON.parse(line.slice(6)) : null
  }).filter(Boolean)
}

// ── 1. 纯函数单测 ──
async function testHelpers() {
  assert.equal(
    buildContextText([{ role: 'assistant', text: 'A' }, { role: 'user', text: 'B' }, 'C']),
    '[assistant] A\n\n[user] B\n\n[user] C')
  assert.equal(buildContextText([{ role: 'weird', content: [{ type: 'text', text: 'X' }] }]), '[user] X')
  assert.equal(buildContextText('not-array'), '')
  const many = Array.from({ length: 30 }, (_, i) => `m${i}`)
  assert.equal(buildContextText(many).split('\n\n').length, 20, '最多保留最后 20 条')
  const long = buildContextText([{ text: 'x'.repeat(3000) }])
  assert.ok(long.length <= 2000 + '[user] '.length, '单条截断到 2000 字')
  assert.equal(safeSessionId('abc-123_XYZ'), 'abc-123_XYZ')
  assert.equal(safeSessionId(' bad id '), '')
  assert.equal(safeSessionId('../etc'), '')
  assert.equal(safeSessionId(''), '')
  console.log('PASS 上下文助手：角色/上限/安全 ID')
}

// 通用 mock ctx：记录 create 参数和 followup 消息。
function makeCtx(traces, disposers = []) {
  return {
    logger: { info() {}, warn() {} },
    effect(handler) { const dispose = handler(); disposers.push(dispose); return dispose },
    inject(deps, handler) {
      const scope = {
        systemPrompt: { section: () => () => {} },
        tools: { register: () => () => {} },
      }
      const dispose = handler(scope)
      disposers.push(dispose)
      return dispose
    },
    agentLoop: {
      async create(id, options, meta) {
        traces.creates.push({ id, options, meta })
        return {
          id,
          set federationVia(v) { traces.vias?.push(v) },
          // 真实内核 agent 带作用域级 tools.restrict，派活硬守卫据此安装（测试版全授权 fail-closed）。
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          followup(message) { traces.followups.push({ id, message }) },
          async whenIdle() {},
          session: { ownEvents() { return [
            // 真实内核 SessionEvent：type 在事件顶层，正文在 data.message（不是 data.type）。
            { type: 'assistant/message', seq: 1, data: { turn: 1, step: 1,
              message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } } },
          ] } },
          abort() {},
        }
      },
      abort() {},
    },
    webServer: { register({ path, handler }) { traces.routes.set(path, handler); return () => {} } },
  }
}

// ── 2. executor 层 ──
async function testExecutor() {
  const traces = { creates: [], followups: [], routes: new Map() }
  const exec = createAgentExecutor(makeCtx(traces), {
    provider: 'default-provider', model: 'default-model', reasoningEffort: 'low',
  })
  const emit = () => {}

  const plain = await exec.run({ callId: 'e1', capability: 'agent', params: { prompt: 'hi' } }, emit)
  assert.equal(plain.ok, true)
  assert.equal(traces.creates[0].options.model, 'default-model', '默认模型应生效')
  assert.equal(traces.creates[0].options.reasoningEffort, 'low')
  assert.match(traces.creates[0].id, /^fed-[0-9a-f-]{36}$/, '未指定 sessionId 时用 fed- 前缀的新 UUID（防派活死循环）')

  const resumed = await exec.run({
    callId: 'e2', capability: 'agent',
    params: {
      prompt: 'next', sessionId: 'sess-42', model: 'override-model',
      context: [{ role: 'assistant', text: 'previous answer' }],
    },
  }, emit)
  assert.equal(resumed.ok, true)
  // 派活会话强制 fed- 前缀（防显式 sessionId 绕过工具层二次转派守卫），续接语义仍保留原 id
  assert.equal(traces.creates[1].id, 'fed-sess-42', 'sessionId 应续接并强制 fed- 前缀')
  assert.equal(traces.creates[1].options.model, 'override-model', '单次覆盖默认模型')
  const msg = traces.followups[1].message.content[0].text
  assert.ok(msg.includes('[assistant] previous answer'), '历史应注入消息')
  assert.ok(msg.includes('当前任务：\nnext'), '当前任务保留')
  assert.equal(resumed.result.sessionId, 'fed-sess-42')
  assert.equal(resumed.result.model, 'override-model')
  assert.equal(resumed.result.resumed, true)
  assert.ok(resumed.result.contextChars > 0)
  console.log('PASS executor：续接/注入/模型覆盖/结果元数据')
}

// ── 3. REST 层（两个真实 daemon 经 TCP 互联） ──
async function testRest() {
  // 两个真实 daemon 经 TCP 互联，A 主动拨 B。
  const tracesA = { creates: [], followups: [], routes: new Map() }
  const tracesB = { creates: [], followups: [], routes: new Map(), vias: [] }
  const dispA = []; const dispB = []
  const ctxA = makeCtx(tracesA, dispA); const ctxB = makeCtx(tracesB, dispB)
  apply(ctxA, {
    peerId: 'A', name: 'A', listenPort: 39151, listenHost: '127.0.0.1', transportMode: 'direct', allowedPeers: ['B'],
    resultStoreDir: 'none', // M5：禁用结果落盘，不得创建名为 none 的目录
  })
  apply(ctxB, {
    peerId: 'B', name: 'B', listenPort: 39152, listenHost: '127.0.0.1', transportMode: 'direct', allowedPeers: ['A'],
    dialHost: '127.0.0.1', dialPort: 39151,
  })
  const routesA = tracesA.routes; const routesB = tracesB.routes
  // 等 A/B 经 TCP 握手互认（固定 250ms 在负载下会偶发 peer-not-found）。
  for (let i = 0; i < 30; i++) {
    const p = await call(routesA, '/federation/peers')
    if (p.peers?.some(x => x.id === 'B')) break
    await sleep(100)
  }
  try {
    const before = await call(routesA, '/federation/model')
    assert.equal(before.model, null)
    const changed = await call(routesA, '/federation/model', {
      model: 'adjusted-model', provider: 'adjusted-provider', reasoningEffort: 'high',
    })
    assert.equal(changed.model, 'adjusted-model')
    const after = await call(routesA, '/federation/model')
    assert.equal(after.provider, 'adjusted-provider')

    // 不传 model → 用调整后的默认（B 的 executor 收到）
    const r1 = await call(routesA, '/federation/invoke', {
      target: 'B', params: { prompt: 'one' },
    })
    assert.equal(r1.ok, true)
    const lastCreateB = () => tracesB.creates[tracesB.creates.length - 1]
    assert.equal(lastCreateB().options.model, 'adjusted-model', '运行时默认模型应传给对端')
    assert.equal(r1.model, 'adjusted-model')
    assert.equal(r1.resumed, false)

    // 传 model + sessionId + context → 单次覆盖与续接
    const streamRes = mockRes()
    await routesA.get('/federation/invoke/stream')(mockReq('/federation/invoke/stream', {
      target: 'B', params: {
        prompt: 'two', model: 'single-model', sessionId: 'sess-rest',
        context: [{ role: 'assistant', text: 'old' }],
      },
    }), streamRes)
    const events = parseSSE(streamRes.body)
    const done = events.find(e => e.kind === 'done')
    assert.equal(done.ok, true)
    assert.equal(done.model, 'single-model')
    assert.equal(done.sessionId, 'fed-sess-rest')
    assert.equal(done.resumed, true)
    assert.ok(done.contextChars > 0)
    assert.equal(lastCreateB().options.model, 'single-model')
    assert.equal(lastCreateB().id, 'fed-sess-rest')

    // M3：REST 带 sessionId 时以本机会话注册表的可信 via 为准，不信任 body.via；
    // fed- 会话头（body 或 header）fail-closed。
    rememberSessionVia('sess-via-trusted', ['ORIGIN-X'])
    const viaRes = await call(routesA, '/federation/invoke', {
      target: 'B', sessionId: 'sess-via-trusted', params: { prompt: 'via' }, via: ['FORGED'],
    })
    assert.equal(viaRes.ok, true)
    const trustedVia = tracesB.vias.at(-1) || []
    assert.ok(trustedVia.includes('ORIGIN-X'), 'M3：REST 带 sessionId 时 via 取注册表可信链')
    assert.ok(!trustedVia.includes('FORGED'), 'M3：不信任 body.via 伪造链')
    const loopBody = await call(routesA, '/federation/invoke', {
      target: 'B', sessionId: 'fed-loop', params: { prompt: 'bad' },
    })
    assert.equal(loopBody.code, 'dispatch-loop-guard', 'M3：fed- body.sessionId fail-closed')
    const loopReq = mockReq('/federation/invoke', { target: 'B', params: { prompt: 'bad' } })
    loopReq.headers = { 'x-dsh-session-id': 'fed-loop-header' }
    const loopRes = mockRes()
    await routesA.get('/federation/invoke')(loopReq, loopRes)
    assert.equal(JSON.parse(loopRes.body).code, 'dispatch-loop-guard', 'M3：fed- header session fail-closed')
    assert.equal(existsSync('none'), false, 'M5：resultStoreDir=none 不得创建名为 none 的目录')

    const diag = await call(routesA, '/federation/diagnostics')
    assert.ok(diag.checks.some(c =>
      c.name === 'defaultModel' && c.message.includes('adjusted-model')))
    console.log('PASS REST：运行时改默认模型 + 单次覆盖 + 续接 + 诊断显示')
  } finally {
    for (const dispose of [...dispA, ...dispB]) {
      try { await dispose?.() } catch { /* 忽略清理失败 */ }
    }
  }
}

try {
  await testHelpers()
  await testExecutor()
  await testRest()
  console.log('\nALL CONTEXT TESTS PASSED')
} catch (err) {
  console.error('FAILED:', err?.stack || err)
  process.exitCode = 1
}
