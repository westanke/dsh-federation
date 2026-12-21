/**
 * 幂等键 + 持久化去重表单元/e2e：node:assert/strict，不依赖 vitest。
 * 覆盖：未见过→check null、inflight、成功/失败结算都落表、重复 begin、
 *       非法 key 拒绝、纯内存 stats、持久化重启重读、maxLines 裁剪、ttlMs 过期。
 * 临时目录用 os.tmpdir() 下唯一子目录，全部 try/finally 清理干净。
 * 用法：node test/idempotency.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { IdempotencyStore } from '../host/idempotency.js'

const results = {}
const pending = []
const run = (name, fn) => {
  const fail = (err) => { results[name] = false; console.error(`✗ ${name}: ${err.message}`) }
  try {
    const r = fn()
    if (r && typeof r.then === 'function') {
      pending.push(r.then(() => { results[name] = true }, fail))
    } else {
      results[name] = true
    }
  } catch (err) { fail(err) }
}

// ---- 1~5：纯内存模式 ----
run('未见过→null / begin→inflight / settle 成功→check 返回结算', () => {
  const s = new IdempotencyStore()
  assert.equal(s.check('k1'), null)          // 未见过
  assert.equal(s.begin('k1'), true)          // 拿到执行权
  assert.equal(s.hasInflight('k1'), true)    // 已开始未结算
  assert.equal(s.check('k1'), null)          // inflight 还不是结算结果
  assert.equal(s.settle('k1', { ok: true, result: { answer: 42 } }), true)
  assert.deepEqual(s.check('k1'), { ok: true, result: { answer: 42 } })
  assert.equal(s.hasInflight('k1'), false)   // 结算后清 inflight
})

run('失败也落表：settle 失败→check 返回 {ok:false,code}', () => {
  const s = new IdempotencyStore()
  assert.equal(s.begin('k2'), true)
  assert.equal(s.settle('k2', { ok: false, code: 'timeout' }), true)
  assert.deepEqual(s.check('k2'), { ok: false, code: 'timeout' })
})

run('重复 begin 返回 false（inflight 与已结算都算重复）', () => {
  const s = new IdempotencyStore()
  assert.equal(s.begin('k3'), true)
  assert.equal(s.begin('k3'), false)         // inflight 重复
  s.settle('k3', { ok: true, result: 'done' })
  assert.equal(s.begin('k3'), false)         // settled 重复
})

run('非法 key 一律拒绝，不抛错', () => {
  const s = new IdempotencyStore()
  const bad = ['', 'has space', 'a'.repeat(129), '../x', '中文', 'a/b', 'a.b', null, undefined, 123]
  for (const key of bad) {
    assert.equal(s.check(key), null)
    assert.equal(s.begin(key), false)
    assert.equal(s.hasInflight(key), false)
    assert.equal(s.settle(key, { ok: true, result: 1 }), false)
  }
  // 合法边界：1 位与 128 位都接受
  assert.equal(s.begin('a'), true)
  assert.equal(s.begin('A'.repeat(128)), true)
})

run('纯内存模式 stats.enabled=false', () => {
  const s = new IdempotencyStore()
  s.begin('x'); s.settle('x', { ok: true, result: 1 })
  s.begin('y') // 留一个 inflight
  const st = s.stats()
  assert.equal(st.enabled, false)
  assert.equal(st.size, 2)
  assert.equal(st.settled, 1)
  assert.equal(st.inflight, 1)
})

// ---- 6：持久化模式，重启重读 ----
run('持久化：落盘 + 新建实例重读结算记录（成功/失败都可读）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-fed-idem-restart-'))
  try {
    const p1 = new IdempotencyStore({ dir })
    assert.equal(p1.enabled, true)
    assert.equal(p1.begin('pk1'), true)
    assert.equal(p1.settle('pk1', { ok: true, result: { v: 1 } }), true)
    assert.equal(p1.begin('pk2'), true)
    assert.equal(p1.settle('pk2', { ok: false, code: 'runtime-error' }), true)
    assert.ok(existsSync(join(dir, 'idempotency.jsonl')))
    p1.close()

    // 模拟重启：新实例指向同一目录
    const p2 = new IdempotencyStore({ dir })
    assert.deepEqual(p2.check('pk1'), { ok: true, result: { v: 1 } })
    assert.deepEqual(p2.check('pk2'), { ok: false, code: 'runtime-error' })
    assert.equal(p2.begin('pk1'), false) // 已结算记录重启后仍判重
    p2.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- 7a：maxLines 裁剪（含磁盘行数验证） ----
run('maxLines 裁剪：只保留最新 N 条，磁盘同步', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-fed-idem-trim-'))
  try {
    const s = new IdempotencyStore({ dir, maxLines: 3 })
    for (let i = 0; i < 5; i++) {
      assert.equal(s.begin(`k${i}`), true)
      assert.equal(s.settle(`k${i}`, { ok: true, result: i }), true)
    }
    assert.equal(s.stats().size, 3)
    assert.equal(s.check('k0'), null)                       // 最旧被裁掉
    assert.equal(s.check('k1'), null)
    assert.deepEqual(s.check('k4'), { ok: true, result: 4 }) // 最新保留
    const lines = readFileSync(join(dir, 'idempotency.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.equal(lines.length, 3)
    s.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- 7b：ttlMs 过期（check 返回 null 并删，重启不再读到） ----
run('ttlMs 过期：check 返回 null 并删除，重启不再读到', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-fed-idem-ttl-'))
  try {
    const s = new IdempotencyStore({ dir, ttlMs: 30 })
    assert.equal(s.begin('exp'), true)
    assert.equal(s.settle('exp', { ok: false, code: 'timeout' }), true)
    assert.deepEqual(s.check('exp'), { ok: false, code: 'timeout' })
    await new Promise(r => setTimeout(r, 60))
    assert.equal(s.check('exp'), null)      // 过期视为未见过
    assert.equal(s.stats().size, 0)         // 过期记录已删除

    const s2 = new IdempotencyStore({ dir, ttlMs: 30 })
    assert.equal(s2.check('exp'), null)     // 磁盘上也被清掉
    s.close(); s2.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// 回执绝对时间：失败/成功结算记录保存时间字段，重放完整透传（不只给耗时秒数）
{
  const s = new IdempotencyStore({})
  const times = {
    startedAt: '2026-12-21T14:00:00.000Z',
    startedAtText: '2026-12-21 22:00:00',
    endedAt: '2026-12-21T14:00:30.000Z',
    endedAtText: '2026-12-21 22:00:30',
    durationMs: 30000,
  }
  s.begin('timed-fail')
  s.settle('timed-fail', { ok: false, code: 'runtime-error', ...times })
  const replay = s.check('timed-fail')
  assert.equal(replay.ok, false)
  assert.equal(replay.code, 'runtime-error')
  for (const [k, v] of Object.entries(times)) assert.equal(replay[k], v, `失败重放应带 ${k}`)

  s.begin('timed-ok')
  s.settle('timed-ok', { ok: true, result: { text: 'OK', ...times }, ...times })
  const replay2 = s.check('timed-ok')
  assert.equal(replay2.result.text, 'OK')
  assert.equal(replay2.startedAtText, times.startedAtText)
  s.close()
}

// 等所有异步用例（ttlMs 过期）跑完再汇总
await Promise.all(pending)
console.log('RESULTS', JSON.stringify(results))
const ok = Object.values(results).every(Boolean)
console.log(ok
  ? '\nPASS — 幂等键：check/begin/settle、失败也落表、重复拒绝、非法 key、内存/持久化、maxLines/ttl'
  : '\nFAIL')
process.exit(ok ? 0 : 1)
