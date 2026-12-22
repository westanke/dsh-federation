/**
 * 每 target 有界串行队列（0.0.27）：同一目标严格串行，避免并发 dispose 在途会话；
 * 不同目标互不阻塞。出站按 target 排队，入站按本机身份单键排队。
 *
 * 由 index.js 与 host/daemon.js 共用，统一覆盖工具层、REST /invoke、/invoke/batch、
 * /invoke/stream、@成员快捷派活与 daemon 出站/入站，消除队列覆盖面不全的盲区。
 * 满队列回固定错误码 busy，防无界堆积。纯函数式工厂，便于单测可证伪。
 */
export function createTargetQueue(maxPerTarget = 8, maxTargets = 128) {
  const tails = new Map()
  const depths = new Map()
  return {
    run(target, fn) {
      const key = String(target || '_default')
      const depth = depths.get(key) || 0
      if (depth >= maxPerTarget || (tails.size >= maxTargets && !tails.has(key))) {
        return Promise.resolve({ ok: false, code: 'busy', text: 'target queue full' })
      }
      depths.set(key, depth + 1)
      const prev = tails.get(key) || Promise.resolve()
      const next = prev.then(fn, fn).finally(() => {
        const d = depths.get(key) || 1
        if (d <= 1) depths.delete(key)
        else depths.set(key, d - 1)
        if (tails.get(key) === tracked) tails.delete(key)
      })
      const tracked = next
      tails.set(key, tracked)
      return next
    },
    stats(target) {
      const key = String(target || '_default')
      return { depth: depths.get(key) || 0, targets: tails.size }
    },
    clear() {
      tails.clear()
      depths.clear()
    },
  }
}
