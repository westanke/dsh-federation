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
    const data = rec?.data
    if (data?.type !== 'assistant/message') continue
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
  const cwd = options.cwd ?? ''
  const timeoutMs = Number(options.timeoutMs) || 90000
  const capabilities = Array.isArray(options.capabilities) ? options.capabilities : [CAPABILITY]
  const meta = cwd ? { cwd } : {}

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

      // 本次覆盖 > 插件默认；缺省 provider 保持 deepseek-official，model 不指定则走宿主默认。
      const model = override(params.model, 64) || defaultModel
      const provider = override(params.provider, 64) || defaultProvider
      const reasoningEffort = override(params.reasoningEffort, 32) || defaultEffort
      const agentOptions = {
        provider,
        ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
      }

      // 会话续接 + 显式历史上下文（两者可并用）。
      const sessionId = safeSessionId(params.sessionId) || crypto.randomUUID()
      const contextText = buildContextText(params.context)
      const messageText = contextText
        ? `以下是之前的对话上下文：\n${contextText}\n\n当前任务：\n${prompt}`
        : prompt

      let agent
      try {
        agent = await ctx.agentLoop.create(sessionId, agentOptions, meta)
      } catch {
        return { ok: false, code: 'runtime-error' }
      }

      try {
        const userMessage = {
          id: crypto.randomUUID(),
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: messageText }],
        }
        agent.followup(userMessage)
        // 端到端超时 + 取消：agent 卡住不能让 pending 悬挂；取消则尽快收敛。
        // 底层 agent 若支持 abort()/cancel()，取消时顺手中止，避免继续烧 token。
        const abortIfNeeded = () => {
          if (!signal?.aborted) return
          try {
            // 不要再用 ??：abort() 返回 void 时右侧仍会执行，造成同一 agent 双重中止。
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
          // 正常完成时也必须清掉超时定时器，否则它会长期占住事件循环（进程无法干净退出）。
          if (timeoutTimer) clearTimeout(timeoutTimer)
        }

        const events = typeof agent.session?.ownEvents === 'function' ? agent.session.ownEvents() : []
        const text = extractAssistantText(events)
        if (!text) return { ok: false, code: 'runtime-error' }

        // 结果分块 emit（内容真实，非逐 token 流式；与 bridge 版一致）。
        const chunkSize = 240
        for (let i = 0; i < text.length; i += chunkSize) {
          if (signal?.aborted) return { ok: false, code: 'cancelled' }
          emit({ kind: 'chunk', text: text.slice(i, i + chunkSize) })
        }
        return {
          ok: true,
          result: {
            text,
            sessionId: agent.id,
            empty: false,
            capabilities,
            model: model || null,
            provider,
            reasoningEffort: reasoningEffort || null,
            contextChars: contextText.length,
            resumed: params.sessionId !== undefined && safeSessionId(params.sessionId) !== '',
          },
        }
      } catch (err) {
        return {
          ok: false,
          code: err?.message === 'agent-timeout' ? 'timeout'
            : err?.message === 'agent-cancelled' ? 'cancelled' : 'runtime-error',
        }
      }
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
