/**
 * 派活死循环守卫：识别「当前 agent 是否联邦派活会话或其后代」。
 *
 * 内核 childSessionMeta 只挑白名单字段，插件自定义 meta 不会随子 agent 继承；
 * 但内核 subagent/start 事件给出 parentSessionId → id 边，可以重建多代谱系。
 * 这里把判定抽成纯函数，便于单测覆盖多代场景，不依赖 ctx / 事件时序。
 */

/** 联邦派活会话 id 前缀（大小写不敏感）。 */
const FED_PREFIX = /^fed-/i

/**
 * @param {string} sessionId 当前 agent 的 id（live agent 的 id 即 sessionId）
 * @param {{origin?: string, parentSession?: string} | undefined} header 当前 session.header
 * @param {Map<string,string>} parents child agent id → parent session id（由 subagent/start 维护）
 * @returns {boolean} 是否联邦派活会话或其后代
 */
export function isFederationDescendant(sessionId, header, parents) {
  if (typeof sessionId !== 'string' || !sessionId) return true // fail-closed
  let cur = sessionId
  // 与 daemon MAX_VIA_HOPS=64 对齐，避免长链派活被误判为「非联邦后代」。
  for (let i = 0; i < 64 && cur; i++) {
    if (FED_PREFIX.test(cur)) return true
    cur = parents?.get(cur)
  }
  // 事件边还没到时的直接兜底：子 agent 的 header 自带直接父 sessionId。
  if (header?.origin === 'subagent' && typeof header.parentSession === 'string'
    && FED_PREFIX.test(header.parentSession)) return true
  return false
}
