/**
 * 联邦派活的真实 agent 执行器（dsh-federation 插件 · 独立实现）。
 *
 * 把对端派来的 invoke.params.prompt 交给**本机 DSH agent 真正执行**，不是回显。
 * 与 bridge 版本的区别：这里直接用 Cordis 宿主服务（ctx.agentLoop / ctx.agentPresets），
 * 不依赖 dsh-remote-bridge 的任何设施——这是本插件能独立加载的关键。
 *
 * 执行链路：
 *   1. ctx.agentLoop.create(sessionId 或 randomUUID, agentOptions, {cwd}) 建/续 running agent；
 *   2. agent.followup(userMessage) 投递（可选历史上下文 +）本次 prompt 并唤醒；
 *   3. await agent.whenIdle() 等本轮跑完；
 *   4. 从 agent.session.ownEvents() 的 assistant/message 提取正文作为最终结果。
 *
 * 上下文两种形态（可同时用）：
 *   - params.sessionId：复用同一个 agent session id，让内核侧保留的多轮历史生效（真正的续接）；
 *   - params.context：显式的历史消息数组，拼成有界文本注入本次消息（不依赖内核是否支持续接）。
 *
  * 模型三种粒度：
  *   - config.provider/model/reasoningEffort：插件级默认；
  *   - params.provider/model/reasoningEffort：单次派活覆盖（本次生效，不改全局）；
  *   - 都不填：用宿主默认（provider 缺省 deepseek-official，model 不指定）。
  *   - config.modelChain（有序数组）：按序回退 —— 第 1 个主模型不可用时自动用下一个。
  *
  * 回退语义（用户 2026-12-21 定）：
  *   - 候选来源优先级：单次显式 params.provider/model > config.modelChain > 单模型默认。
  *   - 仅在「模型级失败」（create 抛错、whenIdle 的 runtime-error、空正文）时切下一个；
  *     timeout / cancelled / 显式 sessionId 续接不回退（避免重复烧 token、破坏会话语义）。
  *   - emit 只在最终成功的那次调用（失败尝试不 emit，杜绝重复正文）。
 *
 * 安全：失败只回固定码（FedFailureCode），绝不把内核错误文本（可能含宿主绝对路径）
 * 透给对端；sessionId 只接受安全字符集，上下文条数/字符有硬上限。
 */

const CAPABILITY = 'agent'

/** FedFailureCode 白名单（与 ws-federation 契约一致；未知错误收敛成 runtime-error）。 */
const FAILURE_CODES = new Set([
  'runtime-error',
  'peer-not-found',
  'peer-not-allowed',
  'capability-forbidden',
  'invalid-params',
  'payload-too-large',
  'busy',
  'not-connected',
  'federation-unavailable',
  'timeout',
  'cancelled',
])

const CONTEXT_MAX_MESSAGES = 20
const CONTEXT_MAX_CHARS = 16000
const CONTEXT_ITEM_MAX_CHARS = 2000
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

/** 只接受安全 sessionId；非法值返回空串（调用方改用新 UUID）。 */
export function safeSessionId(value) {
  if (typeof value !== 'string') return ''
  const id = value.trim()
  return SAFE_ID.test(id) ? id : ''
}

/** 单次模型/提供方覆盖：只接受短字符串，空值视为不覆盖。 */
function override(value, maxChars) {
  return typeof value === 'string' && value.trim() && value.trim().length <= maxChars
    ? value.trim() : ''
}

/** 把显式历史消息拼成有界文本；只取最后 N 条，单条与总量都截断。 */
export function buildContextText(context) {
  if (!Array.isArray(context)) return ''
  const parts = []
  let chars = 0
  for (const item of context.slice(-CONTEXT_MAX_MESSAGES)) {
    let role = 'user'
    let text = ''
    if (typeof item === 'string') {
      text = item
    } else if (item && typeof item === 'object') {
      if (item.role === 'assistant' || item.role === 'system' || item.role === 'user') {
        role = item.role
      }
      if (typeof item.text === 'string') text = item.text
      else if (typeof item.content === 'string') text = item.content
      else if (Array.isArray(item.content)) {
        text = item.content
          .filter(part => part?.type === 'text' && typeof part.text === 'string')
          .map(part => part.text)
          .join('')
      }
    }
    if (!text) continue
    text = text.slice(0, CONTEXT_ITEM_MAX_CHARS)
    if (chars + text.length > CONTEXT_MAX_CHARS) break
    chars += text.length
    parts.push(`[${role}] ${text}`)
  }
  return parts.join('\n\n')
}

/** 从 session 事件里提取最后一条 assistant 正文。 */
function extractAssistantText(events) {
  let text = ''
  for (const rec of events ?? []) {
    // 内核 SessionEvent：type 在事件顶层（rec.type），正文在 rec.data.message。
    // 旧 stub/部分实现把 type 放在 rec.data.type，两种都兼容以免漏提取。
    const eventType = rec?.type ?? rec?.data?.type
    if (eventType !== 'assistant/message') continue
    const data = rec?.data
    const content = data.message?.content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') text += part.text
    }
  }
  return text
}

/**
 * 构造真实 agent 执行器。
 * @param ctx Cordis Context（插件 apply 的 ctx），需能拿到 agentLoop / agentPresets。
 * @param options { provider, model, reasoningEffort?, cwd?, timeoutMs?, capabilities? }
 * @returns InvokeExecutor-compatible { run(request, emit, signal) }；signal 为 AbortSignal，
 *   取消时尽快返回 { ok: false, code: 'cancelled' } 并尽量中止底层 agent。
 */
export function createAgentExecutor(ctx, options = {}) {
  const defaultProvider = options.provider ?? 'deepseek-official'
  const defaultModel = options.model ?? ''
  const defaultEffort = options.reasoningEffort ?? ''
  // 有序模型回退链；非法项在入口过滤，保证每项 provider/model 为短字符串。
  const fallbackChain = Array.isArray(options.modelChain)
    ? options.modelChain.filter(item => item && typeof item.provider === 'string'
      && item.provider.trim() && typeof item.model === 'string' && item.model.trim())
      .map(item => ({
        provider: item.provider.trim().slice(0, 64),
        model: item.model.trim().slice(0, 64),
        ...(typeof item.reasoningEffort === 'string' && item.reasoningEffort.trim()
          ? { reasoningEffort: item.reasoningEffort.trim().slice(0, 32) } : {}),
      }))
    : []
  // 会话 cwd 必须是明确的路径：内核以 meta.cwd 决定会话落盘分区，
  // meta.cwd === undefined 会落 _no-cwd，UI 按工作目录分区加载时找不到 → session/not-found。
  // 优先级：面板配置的 cwd > 宿主默认工作目录 > 进程 cwd（始终为绝对路径）。
  // 注意：workingDirectory 不是插件 inject 声明的 baseline 服务，cordis 对未注入属性直接抛错，
  // 必须用 ctx.get?.() 取（缺席返回 undefined），不能用 ctx.workingDirectory?. 可选链（挡不住 throw）。
  let hostCwd = ''
  try {
    const wd = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
    if (typeof wd?.defaultDirectory === 'string') hostCwd = wd.defaultDirectory
  } catch { /* 服务未就绪/未注入，走进程 cwd 兜底 */ }
  const cwd = options.cwd
    || hostCwd
    || (typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '')
  const timeoutMs = Number(options.timeoutMs) || 90000
  const capabilities = Array.isArray(options.capabilities) ? options.capabilities : [CAPABILITY]
  // 始终带上 cwd：即使上面都取不到，也传空串（非 undefined），避免落 _no-cwd 分区。
  const meta = { cwd }

  // 尝试单个模型：返回 { outcome, retryable }。retryable=true 表示是模型级失败、可切下一个。
  // 不在此处 emit：由 run 的成功分支统一 emit，避免失败重试留下重复正文。
  async function attempt(selection, { prompt, contextText, resumeSessionId, signal }) {
    const { provider, model, reasoningEffort } = selection
    const agentOptions = {
      provider,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    }
    // 联邦派活防循环（2026-12-21 事故）：executor 只执行「入站派活」，
    // 必须禁止 agent 把任务/子任务再派给其它节点，否则两端会互相拆任务再派回，形成死循环。
    // 新建会话用 fed- 前缀标记「本会话是联邦派活创建的」，供 federation_dispatch 硬拦截；
    // 显式传入的 sessionId（续接）原样保留，不破坏续接语义。
    const sessionId = resumeSessionId || `fed-${crypto.randomUUID()}`
    const FED_GUARD = [
      '【联邦执行约束 · 最高优先级】',
      '本任务由 dsh-federation 从其它 DSH 节点派发，你正处于「被派活方」执行位置。',
      '严禁调用 federation_dispatch 或任何联邦派活工具；严禁把本任务或任何子任务派给其它节点。',
      '请直接在本机完成全部工作并给出最终结果；违反此约束会造成派活死循环。',
      '',
    ].join('\n')
    const messageText = FED_GUARD + (contextText
      ? `以下是之前的对话上下文：\n${contextText}\n\n当前任务：\n${prompt}`
      : prompt)

    let agent
    try {
      agent = await ctx.agentLoop.create(sessionId, agentOptions, meta)
    } catch {
      return { outcome: { ok: false, code: 'runtime-error' }, retryable: true }
    }

    try {
      const userMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: messageText }],
      }
      agent.followup(userMessage)
      const abortIfNeeded = () => {
        if (!signal?.aborted) return
        try {
          if (typeof agent.abort === 'function') agent.abort()
          else ctx.agentLoop?.abort?.(agent.id)
        } catch { /* 尽力而为 */ }
      }
      let timeoutTimer
      try {
        await Promise.race([
          agent.whenIdle(),
          new Promise((_, reject) => {
            timeoutTimer = setTimeout(() => reject(new Error('agent-timeout')), timeoutMs)
          }),
          signal ? new Promise((_, reject) => {
            if (signal.aborted) return reject(new Error('agent-cancelled'))
            signal.addEventListener('abort', () => reject(new Error('agent-cancelled')), { once: true })
          }) : new Promise(() => {}),
        ]).catch(err => {
          abortIfNeeded()
          throw err
        })
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer)
      }

      const events = typeof agent.session?.ownEvents === 'function' ? agent.session.ownEvents() : []
      const text = extractAssistantText(events)
      if (!text) return { outcome: { ok: false, code: 'runtime-error' }, retryable: true }
      return { outcome: { ok: true, result: { text, sessionId: agent.id } }, retryable: false }
    } catch (err) {
      const code = err?.message === 'agent-timeout' ? 'timeout'
        : err?.message === 'agent-cancelled' ? 'cancelled' : 'runtime-error'
      // 只有 runtime-error（模型调用失败）可回退；timeout/cancelled 不回退。
      return { outcome: { ok: false, code }, retryable: code === 'runtime-error' }
    }
  }

  return {
    async run(request, emit, signal) {
      // 能力门禁：本执行器只认 agent 能力，其它能力由 daemon 上游按 capability 路由。
      if (request.capability !== CAPABILITY) {
        return { ok: false, code: 'capability-forbidden' }
      }
      if (signal?.aborted) return { ok: false, code: 'cancelled' }
      const params = request.params ?? {}
      const prompt = params.prompt
      if (typeof prompt !== 'string' || prompt.trim() === '') {
        return { ok: false, code: 'invalid-params' }
      }

      // 候选来源优先级：单次显式 params > modelChain > 单模型默认。
      // 显式 sessionId 的续接会话不回退（保持会话语义），只用第 1 个候选。
      const resumeSessionId = safeSessionId(params.sessionId)
      const explicitProvider = override(params.provider, 64)
      const explicitModel = override(params.model, 64)
      const explicitEffort = override(params.reasoningEffort, 32)
      let candidates
      if (explicitProvider || explicitModel || explicitEffort) {
        candidates = [{
          provider: explicitProvider || defaultProvider,
          ...(explicitModel || defaultModel ? { model: explicitModel || defaultModel } : {}),
          ...(explicitEffort || defaultEffort ? { reasoningEffort: explicitEffort || defaultEffort } : {}),
        }]
      } else if (fallbackChain.length) {
        candidates = fallbackChain
      } else {
        candidates = [{
          provider: defaultProvider,
          ...(defaultModel ? { model: defaultModel } : {}),
          ...(defaultEffort ? { reasoningEffort: defaultEffort } : {}),
        }]
      }
      if (resumeSessionId) candidates = candidates.slice(0, 1)

      const contextText = buildContextText(params.context)
      let lastOutcome = { ok: false, code: 'runtime-error' }
      for (let i = 0; i < candidates.length; i++) {
        if (signal?.aborted) return { ok: false, code: 'cancelled' }
        const selection = candidates[i]
        const { outcome, retryable } = await attempt(selection, {
          prompt, contextText, resumeSessionId, signal,
        })
        lastOutcome = outcome
        if (outcome.ok) {
          // 只在成功时 emit 正文（失败尝试不 emit，避免重复内容）。
          const text = outcome.result.text
          const chunkSize = 240
          for (let j = 0; j < text.length; j += chunkSize) {
            if (signal?.aborted) return { ok: false, code: 'cancelled' }
            emit({ kind: 'chunk', text: text.slice(j, j + chunkSize) })
          }
          return {
            ok: true,
            result: {
              text,
              sessionId: outcome.result.sessionId,
              empty: false,
              capabilities,
              model: selection.model || null,
              provider: selection.provider,
              reasoningEffort: selection.reasoningEffort || null,
              contextChars: contextText.length,
              resumed: !!resumeSessionId,
              ...(i > 0 ? { fallbackUsed: true, attemptedModels: candidates.slice(0, i + 1).map(c => `${c.provider}/${c.model}`) } : {}),
            },
          }
        }
        if (!retryable || i === candidates.length - 1) break
      }
      return lastOutcome
    },
  }
}

export {
  CAPABILITY as AGENT_CAPABILITY,
  FAILURE_CODES,
  CONTEXT_MAX_MESSAGES,
  CONTEXT_MAX_CHARS,
  CONTEXT_ITEM_MAX_CHARS,
}
