/**
 * 回归：联邦派活 executor 必须给内核 agentLoop.create 传明确的 meta.cwd。
 *
 * 背景：meta.cwd === undefined 时内核把会话落到 _no-cwd 分区，
 * UI 按工作目录分区加载该会话 → session/not-found（"内容发过来却不执行/看不到"错觉）。
 * 本用例证明三种取值路径下 meta.cwd 都是明确字符串：
 *   1. 面板配置 cwd（最高优先级）
 *   2. ctx.get('workingDirectory').defaultDirectory（宿主默认工作目录，经 get 取，非直接属性）
 *   3. process.cwd()（最终兜底）
 * 且永不传 undefined，即使三者都取不到也传空串。
 *
 * 关键：mock ctx 用 Proxy 模拟真实 cordis——未 inject 声明的属性访问直接抛错
 * （"cannot get property X without inject"），可选链挡不住。若实现回退到
 * ctx.workingDirectory?. 直接访问，本用例会在构造 executor 时抛错而失败。
 * 这是 0.0.12 装不上（激活失败回滚到 0.0.11）的真实根因回归。
 *
 * 用法: node test/cwd-meta.mjs
 */
import assert from 'node:assert/strict'
import { createAgentExecutor } from '../host/executor.js'

function makeCtx(extra = {}) {
  const services = {
    agentLoop: {
      async create(id, options, meta) {
        return {
          ctx: { tools: { restrict() {} }, systemPrompt: { section() {} } },
          id,
          followup() {},
          async whenIdle() {},
          session: { ownEvents() { return [
            { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
          ] } },
        }
      },
    },
  }
  // 允许的 inject 属性白名单（对应 index.js 的 inject=['webServer','agentLoop']）。
  // workingDirectory 不在其中：直接访问必须抛错。
  const injected = new Set(['agentLoop', 'webServer', 'logger'])
  return new Proxy(services, {
    get(target, prop) {
      if (typeof prop === 'string' && injected.has(prop)) return target[prop]
      if (prop === 'get') return name => (name === 'workingDirectory' ? extra.workingDirectory : undefined)
      if (prop === 'logger') return { info() {}, warn() {}, error() {} }
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })
}

const run = async (ctx, options) => {
  const exec = createAgentExecutor(ctx, options)
  const result = await exec.run({ callId: 'c1', capability: 'agent', params: { prompt: 'hi' } }, () => {})
  assert.equal(result.ok, true)
  return exec
}

async function main() {
  // 1. 显式 cwd 优先。
  {
    let seen
    const ctx = makeCtx()
    ctx.agentLoop.create = async (id, options, meta) => {
      seen = meta
      return { ctx: { tools: { restrict() {} } }, id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
        { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
      ] } } }
    }
    await run(ctx, { cwd: '/media/wangke/OFFICE/workspace' })
    assert.equal(seen.cwd, '/media/wangke/OFFICE/workspace', '显式 cwd 应透传')
    assert.ok('cwd' in seen, 'meta 必须带 cwd 键')
  }

  // 2. 无显式 cwd 时取宿主默认工作目录。
  {
    let seen
    const ctx = makeCtx({ workingDirectory: { defaultDirectory: '/home/wangke/.dsh' } })
    ctx.agentLoop.create = async (id, options, meta) => {
      seen = meta
      return { ctx: { tools: { restrict() {} } }, id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
        { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
      ] } } }
    }
    await run(ctx, {})
    assert.equal(seen.cwd, '/home/wangke/.dsh', '应取 workingDirectory.defaultDirectory')
    assert.equal(typeof seen.cwd, 'string', 'meta.cwd 必须是字符串')
  }

  // 2b. 回归：即使 ctx 对未注入属性抛错（真实 cordis 语义），也不能激活失败。
  //     若实现用 ctx.workingDirectory?. 直接访问，这里会抛 "without inject"。
  {
    let seen
    const ctx = makeCtx({ workingDirectory: undefined }) // workingDirectory 服务缺席
    ctx.agentLoop.create = async (id, options, meta) => {
      seen = meta
      return { ctx: { tools: { restrict() {} } }, id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
        { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
      ] } } }
    }
    await run(ctx, {}) // 不应抛错
    assert.equal(typeof seen.cwd, 'string', '未注入服务缺席时 meta.cwd 仍为字符串')
  }

  // 3. 都取不到时兜底 process.cwd()，且绝不为 undefined。
  {
    let seen
    const ctx = makeCtx()
    ctx.agentLoop.create = async (id, options, meta) => {
      seen = meta
      return { ctx: { tools: { restrict() {} } }, id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
        { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
      ] } } }
    }
    await run(ctx, {})
    assert.equal(seen.cwd, process.cwd(), '兜底应为 process.cwd()')
    assert.notEqual(seen.cwd, undefined, 'meta.cwd 绝不能是 undefined（否则落 _no-cwd）')
    assert.ok('cwd' in seen, 'meta 必须带 cwd 键')
  }


  console.log('PASS cwd-meta：显式 > 宿主默认 > process.cwd 兜底，meta.cwd 永为明确字符串')
}

main().catch(err => { console.error('FAIL', err); process.exitCode = 1 })
