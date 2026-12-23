/**
 * 团队成员管理与任务板回归（0.0.22）：
 *   federation_team 角色落盘 + 成员清单注入 role；federation_tasks 合并在途/已完成结果并按角色过滤。
 * 用法: node test/team-management.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { FederationDaemon } from '../host/daemon.js'
import { apply } from '../index.js'

const dir = join(process.cwd(), `.fed-test-team-${process.pid}`)
const tools = new Map()
const sections = new Map()
const disposers = []
const fakePeers = [
  { id: 'peer-a', name: 'A', online: true,
    capabilities: ['agent-v1', 'dispatch-guard-v1'], env: { os: 'win32' } },
]
const origPeers = FederationDaemon.prototype.peers
FederationDaemon.prototype.peers = function () { return fakePeers }

const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  get: () => undefined,
  effect(h) { const off = h(); disposers.push(off); return off },
  inject(deps, h) {
    const off = h({
      systemPrompt: { section(s) { sections.set(s.name, s); return () => sections.delete(s.name) } },
      tools: { register(t) { tools.set(t.name, t); return () => tools.delete(t.name) } },
    })
    disposers.push(off)
    return off
  },
  on() { return () => {} },
  agentLoop: { async create(id) { return { id, followup() {}, async whenIdle() {}, abort() {} } } },
  webServer: { register() { return () => {} } },
  // 0.0.30：测试替身补真实内核工具守卫，否则 M9 fail-closed 会拦掉派活（AGENTS.md 第 219 行）。
  tools: { restrict() {}, guard() {} },
}

try {
  apply(ctx, { peerId: 'SELF', transportMode: 'direct', listenPort: 43935, teamStoreDir: dir })
  const team = tools.get('federation_team')
  const tasks = tools.get('federation_tasks')
  const dispatch = tools.get('federation_dispatch')
  assert.ok(team && tasks && dispatch, '三个工具都应注册')

  // 1. 设角色 → 落盘 → list 可见（含离线成员）
  const set = await team.execute({ action: 'set', id: 'peer-a', role: 'build', description: '负责 Windows 构建' })
  assert.equal(set.ok, true)
  const file = join(dir, 'members.json')
  assert.ok(existsSync(file), '角色应落盘到工作区')
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['peer-a'].role, 'build')
  const list = await team.execute({ action: 'list' })
  assert.equal(list.members.find(m => m.id === 'peer-a').role, 'build')
  assert.equal(list.members.find(m => m.id === 'peer-a').description, '负责 Windows 构建')

  // 2. 成员清单 system prompt 注入角色
  const roster = sections.get('federation-peers').text({ session: { id: 'local-1', header: { id: 'local-1' } } })
  assert.ok(roster.includes('role: build') && roster.includes('Windows 构建'), '成员清单应带角色与职责')

  // 3. 后台派活结果进入任务板，并能按角色过滤
  const bg = await dispatch.execute({ target: 'peer-a', prompt: 'x', wait: false }, { agent: { id: 'local-agent' }, signal: { aborted: false } })
  assert.equal(bg.status, 'pending')
  const deadline = Date.now() + 3000
  let board
  while (Date.now() < deadline) {
    board = await tasks.execute({})
    const row = board.tasks.find(t => t.callId === bg.callId)
    if (row && row.status === 'failed') break
    await new Promise(r => setTimeout(r, 20))
  }
  const byRole = await tasks.execute({ role: 'build' })
  assert.ok(byRole.tasks.some(t => t.callId === bg.callId), '任务板应能按角色过滤')
  assert.equal(byRole.tasks.find(t => t.callId === bg.callId).role, 'build')

  // 4. remove 清除角色
  const removed = await team.execute({ action: 'remove', id: 'peer-a' })
  assert.equal(removed.ok, true)
  assert.equal((await team.execute({ action: 'list' })).members.find(m => m.id === 'peer-a').role, '')

  // 5. 派活会话拒绝清单含新工具
  const { FED_DENIED_TOOLS } = await import('../host/executor.js')
  assert.ok(FED_DENIED_TOOLS.includes('federation_team') && FED_DENIED_TOOLS.includes('federation_tasks'))

  console.log('PASS team-management：角色落盘 + prompt 注入 + 任务板合并与角色过滤')
} finally {
  FederationDaemon.prototype.peers = origPeers
  for (const off of disposers.reverse()) { try { off?.() } catch { /* 清理容错 */ } }
  rmSync(dir, { recursive: true, force: true })
}
