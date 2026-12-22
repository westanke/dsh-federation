/**
 * 设置面板回归（issue IL4GDC）：
 *   - /federation/config 只回可编辑字段 + 密钥布尔 + 自动获取来源，绝不回明文密钥；
 *   - /federation/config/save 白名单字段 + 逐项校验，未知字段/非法值一律拒绝；
 *   - 无 configEditor 时明确报 config-editor-unavailable，不谎称已保存；
 *   - 有 configEditor 时写回 patch 并重启（restarting=true）；
 *   - client.js 只暴露必要字段，自动获取项只读展示且密钥用 password 框。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')
const sleep = ms => new Promise(r => setTimeout(r, ms))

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
function mockRes() {
  return {
    statusCode: 0, body: '',
    writeHead(code) { this.statusCode = code },
    end(chunk) { if (chunk) this.body += chunk },
  }
}
async function call(routes, path, body) {
  const handler = routes.get(path)
  assert.ok(handler, `未注册路由 ${path}`)
  const res = mockRes()
  await handler(mockReq(path, body), res)
  return { status: res.statusCode, payload: JSON.parse(res.body || '{}') }
}

function makeCtx(routes, disposers, editor) {
  return {
    logger: { info() {}, warn() {}, error() {} },
    get: key => key === 'configEditor' ? editor : undefined,
    fiber: { entry: 'federation-panel' },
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
      async create(id) {
        return {
          id, followup() {}, async whenIdle() {}, abort() {},
          session: { ownEvents() { return [] } },
        }
      },
      abort() {},
    },
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } },
  }
}

const allDisposers = []
async function start(editor, port) {
  const routes = new Map()
  const disposers = []
  apply(makeCtx(routes, disposers, editor), {
    peerId: 'A', name: 'A', listenPort: port, listenHost: '127.0.0.1',
    allowedPeers: ['B'], transportMode: 'direct',
    authToken: 'SUPER-SECRET', rendezvousToken: 'RV-SECRET',
  })
  allDisposers.push(...disposers)
  await sleep(120) // 等 daemon.start() 的 TCP listen 完成
  return { routes, disposers }
}

async function main() {
  // 1. GET：只回白名单字段；密钥只回布尔，绝不回明文。
  const { routes } = await start(undefined, 39331)
  const cfg = await call(routes, '/federation/config')
  assert.equal(cfg.status, 200)
  const d = cfg.payload
  assert.equal(d.available, true)
  assert.equal(d.writable, false, '无 configEditor 时 writable=false')
  for (const k of ['peerId', 'listenPort', 'listenHost', 'allowedPeers', 'transportMode', 'rendezvousBackend']) {
    assert.ok(Object.hasOwn(d.editable, k), `editable 应含 ${k}`)
  }
  assert.ok(!Object.hasOwn(d.editable, 'name') && !Object.hasOwn(d.fields, 'name'),
    'B3：显示名默认取 peerId，不再作为可编辑字段')
  assert.equal(d.secrets.authToken, true, 'authToken 应回已设置布尔')
  assert.equal(d.secrets.rendezvousToken, true)
  // issue IL4HCQ：gitToken 纳入可编辑白名单+密钥集合，secrets 回布尔不回明文。
  assert.equal(d.secrets.gitToken, false, '未配置 gitToken 时 secrets 应回 false')
  assert.ok(Object.hasOwn(d.fields, 'gitToken'), 'fields 应含 gitToken')
  assert.equal(d.fields.gitToken.type, 'secret', 'gitToken 字段类型应为 secret')
  const raw = JSON.stringify(d)
  assert.ok(!raw.includes('SUPER-SECRET'), 'GET 响应不得回明文 authToken')
  assert.ok(!raw.includes('RV-SECRET'), 'GET 响应不得回明文 rendezvousToken')
  assert.ok(d.auto.hostId?.value, 'hostId 应自动派生')
  assert.ok(d.auto.hostId?.source, 'hostId 应带来源')
  assert.ok(d.auto.gitToken && typeof d.auto.gitToken.configured === 'boolean')
  assert.ok(d.auto.irohBinary?.value)
  // issue IL4H07：owner 从令牌反查、仓库名固定，两者都不再是可编辑字段，只在 auto 只读展示。
  // 测试环境无 git token，反查不会成功，owner/source 为空属正常——只断言结构存在。
  assert.ok(Object.hasOwn(d.auto, 'gitOwner'), 'auto 应含 gitOwner 反查结果')
  assert.ok(typeof d.auto.gitOwner.value === 'string' && typeof d.auto.gitOwner.source === 'string',
    'gitOwner 应带 value/source 字段')
  assert.ok(Object.hasOwn(d.auto, 'gitRepo'), 'auto 应含 gitRepo 固定值')
  assert.equal(d.auto.gitRepo.value, 'federation-RENDEZVOUS', 'gitRepo 应固定')
  assert.equal(d.auto.gitRepo.source, 'fixed', 'gitRepo 来源应为 fixed')
  for (const k of ['hostId', 'irohBinary', 'irohTicket', 'model', 'sharedSecret', 'gitOwner', 'gitRepo']) {
    assert.ok(!Object.hasOwn(d.editable, k), `${k} 不应出现在可编辑字段`)
  }

  // 2. POST 未知字段一律拒绝（含自动获取项、含任意结构）。
  const bad1 = await call(routes, '/federation/config/save', { hostId: 'hack' })
  assert.equal(bad1.payload.ok, false)
  assert.equal(bad1.payload.code, 'invalid-params')
  const bad2 = await call(routes, '/federation/config/save', { peerId: 'A', evil: 1 })
  assert.equal(bad2.payload.ok, false)
  const bad3 = await call(routes, '/federation/config/save', {})
  assert.equal(bad3.payload.ok, false)

  // 3. POST 非法值逐项拒绝。
  const bad4 = await call(routes, '/federation/config/save', { listenPort: 99999 })
  assert.equal(bad4.payload.ok, false)
  assert.equal(bad4.payload.field, 'listenPort')
  const bad5 = await call(routes, '/federation/config/save', { transportMode: 'bogus' })
  assert.equal(bad5.payload.ok, false)
  const bad6 = await call(routes, '/federation/config/save', { allowedPeers: ['../bad'] })
  assert.equal(bad6.payload.ok, false)

  // 4. 无 editor：明确报不可用，不谎称保存。
  const noEditor = await call(routes, '/federation/config/save', { peerId: 'A2' })
  assert.equal(noEditor.payload.ok, false)
  assert.equal(noEditor.payload.code, 'config-editor-unavailable')

  // 5. 有 editor：写回 patch（current 合并 updates）、返回 restarting。
  let saved = null
  const editor = {
    async edit(entry, fn) {
      assert.equal(entry, 'federation-panel')
      saved = fn({ peerId: 'A', authToken: 'SUPER-SECRET' })
    },
  }
  const s2 = await start(editor, 39332)
  const ok = await call(s2.routes, '/federation/config/save', {
    peerId: 'A2', listenPort: 39222, authToken: 'NEW-SECRET', gitToken: 'ghp_NEWTOKEN',
  })
  assert.equal(ok.payload.ok, true, '有 editor 应保存成功')
  assert.equal(ok.payload.restarting, true)
  assert.equal(saved.peerId, 'A2')
  assert.equal(saved.listenPort, 39222)
  assert.equal(saved.authToken, 'NEW-SECRET', '密钥非空应写回')
  assert.equal(saved.gitToken, 'ghp_NEWTOKEN', 'gitToken 非空应写回 patch')
  // 密钥留空 = 维持原值，不写回（fn 收到的 current 不含该键改动）。
  const s3 = await start(editor, 39333)
  saved = null
  const blank = await call(s3.routes, '/federation/config/save', { peerId: 'A3', authToken: '', gitToken: '' })
  assert.equal(blank.payload.ok, true)
  assert.equal(saved.authToken, 'SUPER-SECRET', '密钥留空应保留原值')
  assert.equal(saved.gitToken, undefined, 'gitToken 留空不写回（current 无此键）')
  assert.equal(saved.peerId, 'A3')

  // 6. 未配置 peerId / daemon 未就绪时，配置面板路由仍可读可写（issue IL4GLZ 死锁回归）。
  //    早退分支不能带走 config 路由，否则用户无法从零配置。
  const routesEmpty = new Map()
  const disposersEmpty = []
  apply(makeCtx(routesEmpty, disposersEmpty, undefined), {
    peerId: '', listenPort: 0, allowedPeers: [], transportMode: 'direct',
  })
  const cfgEmpty = await call(routesEmpty, '/federation/config')
  assert.equal(cfgEmpty.status, 200, '未配置 peerId 时 /federation/config 仍应返回 200（表单可出）')
  assert.equal(cfgEmpty.payload.available, true)
  for (const k of ['peerId', 'listenPort', 'listenHost', 'transportMode']) {
    assert.ok(Object.hasOwn(cfgEmpty.payload.editable, k), `未配置时 editable 仍应含 ${k}`)
  }
  // 保存路由也在（无 editor 时明确拒绝，而不是 404）。
  const saveEmpty = await call(routesEmpty, '/federation/config/save', { peerId: 'NEW' })
  assert.equal(saveEmpty.payload.ok, false)
  assert.equal(saveEmpty.payload.code, 'config-editor-unavailable', '未配置时保存路由应存在并明确拒绝')
  allDisposers.push(...disposersEmpty)

  // 7. client.js：只暴露必要字段，密钥 password 框，自动项只读展示。
  const client = read('client.js')
  assert.ok(client.includes('t.settingsCompact'), 'client 面板应直接渲染设置内容（面板只留设置页，无 tab）')
  assert.ok(client.includes('/federation/config/save'), 'client 应提交保存')
  assert.ok(client.includes("type: 'password'"), '密钥输入框应为 password')
  assert.ok(client.includes('t.settingsAuto'), '自动获取项应有只读展示')
  assert.ok(!client.includes("setCfgField('hostId'"), 'hostId 不应有可编辑输入')
  // issue IL4HCQ：gitToken 手填框 + 平台下拉并排，保存按钮在设置区顶部。
  assert.ok(client.includes("setCfgSecret('gitToken'"), 'gitToken 应有手填输入（password 草稿）')
  assert.ok(client.includes('dsh-fed-gitrow'), 'Git 平台下拉与令牌框应并排容器')
  assert.ok(client.includes("disabled: cfgBusy, onClick: saveConfig"), '保存按钮不应因 writable 灰化')

  // 清理所有 daemon 的 effect，避免 TCP server / 定时器残留导致进程挂住。
  for (const dispose of allDisposers) { try { await dispose?.() } catch { /* ignore */ } }

  console.log('PASS 设置面板回归：白名单/校验/密钥不回显/自动来源/editor 持久化/未配置时config可读/client 只读自动项')
}

main().catch(err => { console.error(err); process.exit(1) })
