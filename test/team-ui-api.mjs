/**
 * 智能团队可视化管理面回归（0.0.23）：
 * 面板可视化依赖本机 REST /federation/team 与 /federation/tasks，
 * 且输入框下方胶囊必须是真正的圆角胶囊样式（border-radius + 底色描边）。
 * 用法: node test/team-ui-api.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const dir = join(process.cwd(), `.fed-test-team-ui-${process.pid}`)
const disposers = []

function harness(config) {
  const tools = new Map()
  const routes = new Map()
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
    webServer: { register(r) { routes.set(r.path, r.handler); return () => routes.delete(r.path) } },
  }
  apply(ctx, { peerId: 'SELF', transportMode: 'direct', listenPort: 43940, teamStoreDir: dir, ...config })
  return { tools, routes }
}

const jsonRes = () => {
  const out = { code: 0, body: null }
  return { out, writeHead(c) { out.code = c }, end(t) { out.body = JSON.parse(t) } }
}

const req = (method, url, body) => {
  const r = new EventEmitter()
  r.method = method
  r.url = url
  queueMicrotask(() => {
    if (body !== undefined) r.emit('data', Buffer.from(JSON.stringify(body)))
    r.emit('end')
  })
  return r
}

try {
  const { tools, routes } = harness({})
  assert.ok(routes.get('/federation/team'), '应注册 /federation/team 管理面')
  assert.ok(routes.get('/federation/tasks'), '应注册 /federation/tasks 管理面')

  // 1. 设角色 → REST GET /team、/peers 都能看到，且不含宿主路径
  const setRes = jsonRes()
  await routes.get('/federation/team')(req('POST', '/federation/team'), setRes)
  assert.equal(setRes.out.code, 400)
  const postRes = jsonRes()
  await routes.get('/federation/team')(
    req('POST', '/federation/team', { id: 'dsh-win10', role: 'build', description: 'Windows 构建' }),
    postRes,
  )
  assert.equal(postRes.out.code, 200)
  assert.equal(postRes.out.body.ok, true)
  const getRes = jsonRes()
  await routes.get('/federation/team')(req('GET', '/federation/team'), getRes)
  assert.equal(getRes.out.body.members.length, 1)
  assert.equal(getRes.out.body.members[0].role, 'build')
  assert.equal(getRes.out.body.members[0].description, 'Windows 构建')
  assert.equal(getRes.out.body.members[0].online, false)
  assert.ok(!JSON.stringify(getRes.out.body).includes(dir), '响应不得回显宿主路径')

  const peersRes = jsonRes()
  await routes.get('/federation/peers')(req('GET', '/federation/peers'), peersRes)
  assert.equal(peersRes.out.body.available, true)
  assert.ok(Array.isArray(peersRes.out.body.peers), '/federation/peers 应返回成员表')
  assert.ok(!JSON.stringify(peersRes.out.body).includes(dir), '/federation/peers 不得回显宿主路径')

  // 2. 任务板可按角色/状态过滤，空表时也有 ok:true
  const tasksRes = jsonRes()
  await routes.get('/federation/tasks')(
    req('GET', '/federation/tasks?role=build&status=running'), tasksRes,
  )
  assert.equal(tasksRes.out.code, 200)
  assert.equal(tasksRes.out.body.ok, true)
  assert.ok(Array.isArray(tasksRes.out.body.tasks))

  // 3. 工具与 REST 同源：工具 list 能看到 REST 设的角色，REST DELETE 后工具也看不到
  const teamTool = tools.get('federation_team')
  const listed = await teamTool.execute({ action: 'list' })
  assert.equal(listed.members[0].role, 'build')
  const delRes = jsonRes()
  await routes.get('/federation/team')(
    req('DELETE', '/federation/team', { id: 'dsh-win10' }), delRes,
  )
  assert.equal(delRes.out.code, 200)
  assert.equal((await teamTool.execute({ action: 'list' })).members.length, 0)

  // 4. 客户端胶囊与智能团队可视化静态断言
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(client.includes('border-radius:999px'), '胶囊必须圆角 999px')
  assert.ok(client.includes('background:var(--dsw-alias-bg-layer-1)'), '胶囊必须有底色')
  assert.ok(client.includes("'/federation/team'"), '设置页应调用 /federation/team')
  assert.ok(client.includes("'/federation/tasks'"), '设置页与胶囊应调用 /federation/tasks')
  assert.ok(client.includes("t.teamTitle"), '设置页应渲染智能团队可视化区块')
} finally {
  for (const off of disposers.reverse()) { try { off?.() } catch {} }
  rmSync(dir, { recursive: true, force: true })
}
