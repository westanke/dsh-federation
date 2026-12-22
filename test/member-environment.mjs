/**
 * 成员环境画像 + 把成员引进 prompt + 派活工具 回归（2026-12-21）。
 *   1. collectEnvironment 只采集简单非敏感字段，工具能力只记名字不记路径；
 *   2. hello 帧携带 env，daemon 收到后存进 peerTable，peers() 暴露给 REST；
 *   3. index.js 注册 systemPrompt.section（成员清单）与 federation_dispatch 工具；
 *   4. client.js 注册 @ source（待实现前先断言 prompt 注入路径）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { collectEnvironment, detectTools, compact } from '../host/environment.js'
import { FederationDaemon } from '../host/daemon.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')

// 1. 环境采集：注入字段，验证形状与隐私边界
const env = collectEnvironment({
  platform: 'linux', arch: 'x64', release: '6.1', language: 'zh_CN',
  node: '22.0.0', tools: ['adb', 'hdc'],
  dshVersion: '0.3.0-rc.3', pluginVersion: '0.0.25',
  permissionMode: 'default', fedDeniedTools: ['create_goal', 'federation_dispatch'],
})
assert.equal(env.os, 'linux')
assert.equal(env.arch, 'x64')
assert.equal(env.language, 'zh_CN')
assert.equal(env.runtime, 'node 22.0.0')
assert.deepEqual(env.tools, ['adb', 'hdc'], '工具能力只记名字')
assert.equal(env.dshVersion, '0.3.0-rc.3', '画像应含宿主 DSH 版本')
assert.equal(env.pluginVersion, '0.0.25', '画像应含插件版本')
assert.equal(env.permissionMode, 'default', '画像应含权限模式')
assert.deepEqual(env.fedDeniedTools, ['create_goal', 'federation_dispatch'], '画像应含联邦硬禁工具名')
assert.equal(env.hostname, undefined, '默认不采集主机名（隐私）')
assert.ok(!JSON.stringify(env).includes('/'), '画像不得含路径分隔符')
assert.ok(!JSON.stringify(env).includes('192.'), '画像不得含 IP')
// 空值字段被剔除
assert.deepEqual(compact({ a: '', b: null, c: 'x' }), { c: 'x' })

// 2. hello 帧携带 env → daemon 存 peer → peers() 暴露
const peers = new Map()
const transport = {
  peerId: 'SELF',
  knownPeers: () => ['peer-a'],
  async start(deliver) { this.deliver = deliver },
  async send() {},
  async broadcast() {},
  async close() {},
  onPeerLost() {},
}
const daemon = new FederationDaemon({
  identity: { id: 'SELF', name: 'self', capabilities: ['agent'], env: { os: 'linux', tools: ['adb'] } },
  transport,
  peerTtlMs: 60000,
})
await daemon.start()
// 模拟对端 hello 带 env
await transport.deliver('peer-a', {
  v: 1, t: 'hello', from: 'peer-a', name: 'A',
  capabilities: ['agent'], env: { os: 'win32', language: 'en_US', tools: ['hdc'] },
})
const visible = daemon.peers()
assert.equal(visible.length, 1, 'peer-a 应在线')
assert.equal(visible[0].env.os, 'win32', 'peer env 应被保存并暴露')
assert.deepEqual(visible[0].env.tools, ['hdc'])
await daemon.close()

// 3. index.js：成员清单 prompt 注入 + 派活工具注册
const index = read('index.js')
assert.ok(index.includes("ctx.inject(['systemPrompt', 'tools']"), 'Host 应通过 ctx.inject 动态等待 systemPrompt/tools')
assert.ok(index.includes('scope.systemPrompt.section'), '应注册 systemPrompt.section')
assert.ok(index.includes('federation-peers'), '应有成员清单 section 名')
assert.ok(index.includes('scope.tools.register'), '应注册 agent 工具')
assert.ok(index.includes('federation_dispatch'), '应有派活工具名')
assert.ok(index.includes('describeEnv(p.env)'), '成员清单应包含对端环境画像')
assert.ok(index.includes('invoke(target, \'agent\''), '工具 execute 应复用派活入口')
assert.ok(!index.includes('ctx.systemPrompt?.section'), '不得用未声明 inject 的可选链注册 systemPrompt')
assert.ok(!index.includes('ctx.tools?.register'), '不得用未声明 inject 的可选链注册 tools')

// 4. client.js：注册 @ 联邦成员 source（引进 prompt + 提交拦截派活）
const client = read('client.js')
assert.ok(client.includes("inject: ['slots']"), 'client 静态 inject 只含 baseline 的 slots，不得硬依赖 inputTriggers')
assert.ok(client.includes("ctx.inject(['inputTriggers']"), 'inputTriggers 应通过 ctx.inject 动态等待')
assert.ok(client.includes('inputTriggers.registerSource'), '应注册 @ source')
assert.ok(client.includes("trigger: '@'"), '@ source 的 trigger 应为 @')
assert.ok(client.includes("name: 'federation'"), '@ source 应有 federation 组名')
assert.ok(client.includes('codec:'), '@ source 应有 codec 把成员引进 prompt')
assert.ok(client.includes('serialize: serializeRef'), 'codec.serialize 应序列化成员引用')
assert.ok(client.includes('<federation-peer id='), '序列化文本应含结构化成员标签')
assert.ok(client.includes('matchEnter'), '应支持「@成员 任务」提交拦截')
assert.ok(client.includes("'/federation/invoke'"), '提交拦截应调派活 REST')
assert.ok(client.includes('envText(p.env)'), '@ 候选应显示成员环境画像')

console.log('PASS 成员环境画像 + hello 上报 + prompt 注入 + 派活工具 + @ source')
