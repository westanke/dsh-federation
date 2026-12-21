/**
 * 回归：联邦派活 executor 必须给内核 agentLoop.create 传明确的 meta.cwd。
 *
 * 背景：meta.cwd === undefined 时内核把会话落到 _no-cwd 分区，
 * UI 按工作目录分区加载该会话 → session/not-found（"内容发过来却不执行/看不到"错觉）。
 * 本用例证明三种取值路径下 meta.cwd 都是明确字符串：
 *   1. 面板配置 cwd（最高优先级）
 *   2. ctx.workingDirectory.defaultDirectory（宿主默认工作目录）
 *   3. process.cwd()（最终兜底）
 * 且永不传 undefined，即使三者都取不到也传空串。
 *
 * 用法: node test/cwd-meta.mjs
 */
import assert from 'node:assert/strict'
import { createAgentExecutor } from '../host/executor.js'

function makeCtx(extra = {}) {
  return {
    workingDirectory: extra.workingDirectory,
    agentLoop: {
      async create(id, options, meta) {
        return {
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
      return { id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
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
      return { id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
        { data: { type: 'assistant/message', message: { content: [{ type: 'text', text: 'OK' }] } } },
      ] } } }
    }
    await run(ctx, {})
    assert.equal(seen.cwd, '/home/wangke/.dsh', '应取 workingDirectory.defaultDirectory')
    assert.equal(typeof seen.cwd, 'string', 'meta.cwd 必须是字符串')
  }

  // 3. 都取不到时兜底 process.cwd()，且绝不为 undefined。
  {
    let seen
    const ctx = makeCtx()
    ctx.agentLoop.create = async (id, options, meta) => {
      seen = meta
      return { id, followup() {}, async whenIdle() {}, session: { ownEvents() { return [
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
