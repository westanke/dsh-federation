/**
 * 联邦派活的真实 agent 执行器（dsh-federation 插件 · 独立实现）。
 *
 * 把对端派来的 invoke.params.prompt 交给**本机 DSH agent 真正执行**，不是回显。
 * 与 bridge 版本的区别：这里直接用 Cordis 宿主服务（ctx.agents / ctx.agentLoop / ctx.agentPresets），
 * 不依赖 dsh-remote-bridge 的任何设施——这是本插件能独立加载的关键。
 *
 * 执行链路：
 *   1. 0.4.0 起用 ctx.agents.create({ sessionId, agentOptions, meta: {cwd} })，
 *      0.3.x 回落 ctx.agentLoop.create(sessionId, agentOptions, {cwd})；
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
 *   - **同会话切换**（用户 2026-12-21 追加）：整个回退循环固定一个 sessionId；
 *     agent 已建成就用内核 `agent.model.select()` 在当前会话切模型 + followup 重投任务，
 *     绝不重新 create 新会话；create 失败（无 agent 可复用）才用同一 sessionId 重建。
 *   - emit 只在最终成功的那次调用（失败尝试不 emit，杜绝重复正文）。
 *
 * 防自动续跑（2026-12-21 用户定）：被派活方不得用 goal-round-driver 自动续跑本任务。
 *   - 提示词层：FED_GUARD 明禁 create_goal / update_goal(resume) / 定时续跑；
 *   - 执行层：goal/changed 监听里对派活 agent 的 armed goal 立即 disarm（硬兜底）。
 *   两层缺一不可：提示词约束会被模型忽略，执行层 disarm 才是可靠掐断点。
 *
 * 回执带绝对时间（2026-12-21 用户定）：结果与失败都带 startedAt/endedAt（ISO 8601）
 *   与 durationMs，不再只给「耗时多少秒」；daemon 的 invoke-done 帧原样透传这些字段。
 *
 * 安全：失败只回固定码（FedFailureCode），绝不把内核错误文本（可能含宿主绝对路径）
 * 透给对端；sessionId 只接受安全字符集，上下文条数/字符有硬上限。
 */
import { randomUUID } from 'node:crypto'

const CAPABILITY = 'agent'

/**
 * M3：会话 → 可信 federationVia 链（有界 FIFO）。
 * REST 管理面带 sessionId 时以本注册表为准，不信任调用方在 body.via 里伪造的链。
 */
const sessionViaRegistry = new Map()
const SESSION_VIA_MAX = 512
export function rememberSessionVia(sessionId, via) {
  if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(via) || !via.length) return
  sessionViaRegistry.delete(sessionId)
  sessionViaRegistry.set(sessionId, via.slice(0, 64))
  if (sessionViaRegistry.size > SESSION_VIA_MAX) {
    sessionViaRegistry.delete(sessionViaRegistry.keys().next().value)
  }
}
export function getSessionVia(sessionId) {
  return typeof sessionId === 'string' ? sessionViaRegistry.get(sessionId) : undefined
}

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
  // 0.0.27：严格验收未通过 / 对端能力不足 / 插件重载中断。
  'acceptance-incomplete',
  'unsupported-capability',
  'reload-interrupted',
])

const CONTEXT_MAX_MESSAGES = 20
const CONTEXT_MAX_CHARS = 16000
const CONTEXT_ITEM_MAX_CHARS = 2000
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

// 联邦派活防循环提示词约束（2026-12-21 事故，0.0.21 提到模块级供 index.js 的
// systemPrompt.section 复用，避免两处文案漂移）：executor 拼进首条 user message，
// index.js 按会话条件放进 system prompt；两者共用这一份文本。
export const FED_GUARD = [
  '【联邦执行约束 · 最高优先级】',
  '本任务由 dsh-federation 从其它 DSH 节点派发，你正处于「被派活方」执行位置。',
  '严禁调用 federation_dispatch 或任何联邦派活工具（本会话已隐藏该类工具）；严禁把本任务或任何子任务派给其它节点，包括 @成员 快捷派活。',
  '严禁用 goal 自动续跑本任务：禁止 create_goal / update_goal(resume) 重新武装目标，禁止用定时任务或任何「重启后自动继续」机制推进本任务。',
  '严禁派生 subagent / 子 agent 来绕过上述约束；无论主 agent 还是子 agent，都不得再派活或建目标。',
  '严格按任务描述的范围执行：除非 prompt 明确要求，不做安装软件、写文件、改配置、下载等任务外的副作用操作；不确定时只在结果里报告，不自行决定扩大范围。',
  '请在本轮一次性完成全部工作并给出最终结果；违反以上约束会造成派活死循环或重复执行。',
  '',
].join('\n')

/**
 * 派活会话作用域级硬守卫（0.0.21 A1）：内核各工具引导段与 FED_GUARD 对撞，
 * 且 order 2400–2800 排在 federation-exec-guard(590) 之后；仅靠 prompt 顺序压不住。
 * agent.ctx 是内核给单个 agent 的作用域上下文：systemPrompt.section 同名注册「最近作用域胜出」，
 * tools.restrict({deny}) 对继承工具同时隐藏并禁止执行，普通会话完全不受影响。
 */
export const FED_DENIED_TOOLS = [
  'create_goal', 'update_goal',
  'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
  'subagent', 'subagent_fork', 'workflow', 'ralph', 'team_task_create',
  'federation_dispatch', 'federation_result', 'federation_team', 'federation_tasks',
  'federation_extend',
]
export const FED_SUPPRESSED_SECTIONS = [
  'tool:goal', 'tool:schedule', 'tool:workflow', 'tool:ralph', 'tool:subagent', 'team:policy',
]
/** profile-write 额外禁用的越界工具（0.0.27）：禁装包/禁改全局配置/禁停宿主进程。 */
export const FED_PROFILE_WRITE_DENIED = [
  'plugin_manager', 'install_bundle', 'remove_bundle', 'set_version_exemption',
  'adb_app', 'adb_sh', 'adb_action', 'open_remote_access', 'open_tunnel_config',
  // R2/H2：真实内核注册的通用代码执行/写工具（bash/pwsh/shell/exec 等）必须同级禁止，
  // 否则可借 shell 装包、改全局配置、停宿主进程或直调 REST 绕过 via 守卫。
  'run_code', 'cua_run_code', 'codebuddy_ask',
  'bash', 'pwsh', 'shell', 'exec', 'str_replace_editor',
]
/**
 * read-only 副作用授权下额外禁用的写类工具。
 * 安全加固：read-only 必须包含 profile-write 禁单（含 bash/pwsh/run_code），
 * 再补齐文件写工具，避免黑名单漏项绕过只读约束。
 */
export const FED_READ_ONLY_DENIED = [
  ...FED_DENIED_TOOLS, ...FED_PROFILE_WRITE_DENIED,
  'write', 'edit', 'apply_patch',
]
export const ALLOWED_EFFECTS = ['read-only', 'profile-write', 'full']

export function deniedToolsFor(allowedEffects) {
  if (allowedEffects === 'read-only') {
    return [...new Set([...FED_DENIED_TOOLS, ...FED_READ_ONLY_DENIED])]
  }
  if (allowedEffects === 'profile-write') {
    return [...new Set([...FED_DENIED_TOOLS, ...FED_PROFILE_WRITE_DENIED])]
  }
  return FED_DENIED_TOOLS
}

/**
 * 安装派活会话硬守卫（测试版不向前兼容，全授权 fail-closed）。
 * 依次尝试 tools.restrict（作用域级禁单）与 tools.guard（执行期硬拒绝）；
 * 两者皆不可用则无条件返回 degraded=true，由 executor 对所有授权（含 full）
 * 收敛为 capability-forbidden 并写审计；allowGuardDegradation:true 才允许放宽。
 */
const GUARD_ERROR_MAX = 120

/** 守卫异常脱敏摘要：剥离宿主绝对路径与长随机串，不回显路径/凭据。 */
function guardErrorDetail(err) {
  let text = ''
  try {
    text = err && typeof err.message === 'string' ? err.message : String(err ?? '')
  } catch { return 'unknown-error' }
  text = text
    .replace(/[A-Za-z]:\\[^\s"'`,;)]+/g, '<path>')
    .replace(/(^|[\s"'`,;:=([{])\/[^\s"'`,;)}\]]+/g, '$1<path>')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '<redacted>')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 'unknown-error'
  return text.length > GUARD_ERROR_MAX ? `${text.slice(0, GUARD_ERROR_MAX)}…` : text
}

export function installFedExecutionGuards(agent, allowedEffects, { allowGuardDegradation = false } = {}) {
  const actx = agent?.ctx
  const deny = deniedToolsFor(allowedEffects)
  const denySet = new Set(deny)
  const diagnostics = []
  const suppress = () => {
    for (const name of FED_SUPPRESSED_SECTIONS) {
      try { actx.systemPrompt?.section?.({ name, order: 0, text: () => '' }) } catch { /* 引导段缺席容错 */ }
    }
  }
  // 必须通过 actx.tools 保留 receiver：Cordis createTraceable 的 createShadowMethod
  // 依赖 this 提供 agent scope ctx（dsh-tools 的 restrict 读 this.ctx、guard 读 this.guards）；
  // 解构后裸调会 this===undefined 抛 TypeError，导致 M9 fail-closed 双向自锁（0.0.34 实测）。
  const tools = actx?.tools
  const probe = { restrict: typeof tools?.restrict === 'function', guard: typeof tools?.guard === 'function' }
  const installGuard = () => {
    if (!probe.guard) return false
    try {
      tools.guard(exec => denySet.has(exec?.name) ? 'federation dispatch guard: tool denied by allowedEffects' : undefined)
      return true
    } catch (err) {
      diagnostics.push(`guard-threw: ${guardErrorDetail(err)}`)
      return false
    }
  }
  if (probe.restrict) {
    try {
      // M6：内核 tools.restrict 禁止命名 PTC 保留入口 run_code（否则整次 restrict 抛错）；
      // 从 restrict 禁单剔除，再叠加执行期 guard 用完整 deny 拦 run_code。
      tools.restrict({ deny: deny.filter(name => name !== 'run_code') })
      installGuard()
      suppress()
      return { installed: true, degraded: false, reason: '', probe, diagnostics }
    } catch (err) {
      // restrict 抛错不直接判死：继续尝试 guard 兜底，同时保留脱敏异常供诊断。
      diagnostics.push(`restrict-threw: ${guardErrorDetail(err)}`)
    }
  }
  if (installGuard()) {
    suppress()
    return { installed: true, degraded: false, reason: 'tools.guard fallback', probe, diagnostics }
  }
  const reason = 'tools.restrict and tools.guard unavailable'
  return {
    installed: false, degraded: true,
    reason: allowGuardDegradation ? `${reason} (allowed)` : reason,
    probe,
    diagnostics,
  }
}

/** ISO 8601 绝对时间（无参=当前时刻）；回执用，替代只给耗时秒数。 */
function isoTime(ts) {
  const d = ts === undefined ? new Date() : (ts instanceof Date ? ts : new Date(ts))
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

/** 本地可读时钟 YYYY-MM-DD HH:mm:ss（回执文本用，时区跟随宿主）。 */
function clockText(ts) {
  const d = ts === undefined ? new Date() : (ts instanceof Date ? ts : new Date(ts))
  if (Number.isNaN(d.getTime())) return ''
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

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

/**
 * 从 session 事件里提取本轮 assistant 正文。
 * 只取最后一条有正文的 assistant/message（M7）：续接会话时 ownEvents() 含此前轮次，
 * 全量拼接会把历史正文当成本轮结果，回执污染且 token 成倍放大。
 */
function extractAssistantText(events) {
  const list = events ?? []
  for (let i = list.length - 1; i >= 0; i--) {
    const rec = list[i]
    // 内核 SessionEvent：type 在事件顶层（rec.type），正文在 rec.data.message。
    // 旧 stub/部分实现把 type 放在 rec.data.type，两种都兼容以免漏提取。
    const eventType = rec?.type ?? rec?.data?.type
    if (eventType !== 'assistant/message') continue
    const data = rec?.data
    const content = data.message?.content
    if (!Array.isArray(content)) continue
    let text = ''
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') text += part.text
    }
    if (text) return text // 从后往前第一条有正文的即本轮结果
  }
  return ''
}

/**
 * 从最终正文解析结构化验收回执（0.0.26）：取最后一个合法 JSON 代码块，
 * 仅保留 acceptance 指定的字段，避免把自由文本塞进结构化结果。
 */
export function extractAcceptance(text, fields) {
  if (typeof text !== 'string' || !Array.isArray(fields) || fields.length === 0) return undefined
  const names = fields.filter(f => typeof f === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(f)).slice(0, 32)
  if (!names.length) return undefined
  let parsed = null
  for (const hit of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    try {
      const obj = JSON.parse(hit[1].trim())
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj
    } catch { /* 忽略非 JSON 代码块 */ }
  }
  if (!parsed) return null
  const out = {}
  for (const name of names) if (Object.prototype.hasOwnProperty.call(parsed, name)) out[name] = parsed[name]
  return out
}

/**
 * 严格验收（0.0.27）：acceptance 为 null 或任一字段缺失/为空都视为未完成。
 * 返回 {ok, missing, acceptance}；acceptance 本身不是完成条件，只有 ok:true 才是。
 */
export function validateAcceptance(acceptance, fields) {
  const names = (Array.isArray(fields) ? fields : [])
    .filter(f => typeof f === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(f)).slice(0, 32)
  if (!names.length) return { ok: true, missing: [], acceptance: acceptance ?? {} }
  const obj = acceptance && typeof acceptance === 'object' ? acceptance : {}
  const missing = names.filter(name => {
    if (!Object.prototype.hasOwnProperty.call(obj, name)) return true
    const v = obj[name]
    return v === null || v === undefined || v === ''
      || (Array.isArray(v) && v.length === 0)
      || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)
  })
  return { ok: missing.length === 0, missing, acceptance: obj }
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

  // DSH 0.4.0-alpha.2 移除 ctx.agentLoop.create()，改由 ctx.agents.create({ sessionId, agentOptions, meta })
  // 返回 { agent, dispose }。0.3.x 没有 ctx.agents 服务，用可选探测保持双版本兼容。
  let agentsRegistry
  try {
    const candidate = typeof ctx.get === 'function' ? ctx.get('agents', false) : ctx.agents
    if (candidate && typeof candidate.create === 'function') agentsRegistry = candidate
  } catch { agentsRegistry = undefined }

  /** 建 Agent：0.4.x 走 ctx.agents.create，0.3.x 回落 ctx.agentLoop.create；统一返回裸 Agent。 */
  const createFedAgent = async (sessionId, agentOptions, meta) => {
    if (agentsRegistry) {
      const handle = await agentsRegistry.create({ sessionId, agentOptions, meta })
      return handle?.agent ?? handle
    }
    return await ctx.agentLoop.create(sessionId, agentOptions, meta)
  }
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

  // goal guard 只装一次，绑回退循环里那个固定 agent（闭包读 state.agent，重建后自动指向新 agent）。
  function installGoalGuard(state) {
    if (state.guardInstalled) return
    state.guardInstalled = true
    let goalsSvc
    try { goalsSvc = typeof ctx.get === 'function' ? ctx.get('goals') : undefined } catch { goalsSvc = undefined }
    if (!goalsSvc || typeof ctx.on !== 'function') return
    state.goalsSvc = goalsSvc
    state.offGoalGuard = ctx.on('goal/changed', ({ agent: liveAgent }) => {
      if (!liveAgent || !state.agent || liveAgent.id !== state.agent.id) return
      try {
        const goal = typeof goalsSvc.get === 'function' ? goalsSvc.get(liveAgent) : undefined
        if (goal && goal.activation === 'armed' && typeof goalsSvc.disarm === 'function') {
          goalsSvc.disarm(liveAgent)
        }
      } catch { /* goal 服务异常时只降级，不影响派活主流程 */ }
    }) || (() => {})
  }
  function cleanupGoalGuard(state) {
    try { state.offGoalGuard?.() } catch { /* 清理容错 */ }
    disarmAgent(state, state.agent)
  }
  /** 安全 disarm：goal 服务缺席或 agent 已失效时只降级，不影响派活主流程。 */
  function disarmAgent(state, agent) {
    if (!agent || !state.goalsSvc || typeof state.goalsSvc.disarm !== 'function') return
    try { state.goalsSvc.disarm(agent) } catch { /* 清理容错 */ }
  }

  // 尝试单个模型：返回 { outcome, retryable }。retryable=true 表示是模型级失败、可切下一个。
  // 同会话切换（用户 2026-12-21 追加）：回退复用 state.agent，用内核 agent.model.select()
  // 在当前会话切模型 + followup 重投同一任务；sessionId 全程固定，绝不新开会话。
  // 不在此处 emit：由 run 的成功分支统一 emit，避免失败重试留下重复正文。
  async function attempt(selection, state, {
    prompt, contextText, signal, fedAttachments, fedAcceptance, fedAcceptanceStrict,
    fedAllowedEffects, onGuardFailure, onGuardState, allowGuardDegradation,
    deadline,
  }) {
    const { provider, model, reasoningEffort } = selection
    const modelSelection = {
      provider,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    }
    // 0.0.26 附加上下文只增不改 wire：附件清单、验收字段、副作用授权级别。
    let extra = ''
    if (Array.isArray(fedAttachments) && fedAttachments.length) {
      const list = fedAttachments.slice(0, 8).map(a => `${a.name}(${a.size}B, sha256:${String(a.sha256 || '').slice(0, 16)})`).join('、')
      extra += `\n\n【随任务收到的附件】已通过 file-transfer 送达本机接收目录：${list}。可用 federation_file 的 read 动作按文件名读取正文。`
    }
    if (Array.isArray(fedAcceptance) && fedAcceptance.length) {
      extra += `\n\n【验收回执要求】请在最终回复末尾附一个 JSON 代码块，至少包含字段：${fedAcceptance.join('、')}。`
    }
    if (fedAllowedEffects && fedAllowedEffects !== 'full') {
      extra += fedAllowedEffects === 'read-only'
        ? '\n\n【副作用授权】read-only：仅只读审查，禁止写文件、安装软件、改配置、启停服务。'
        : '\n\n【副作用授权】profile-write：允许在隔离 profile 内安装/重载，禁止越界改动：禁装系统包、禁改全局配置、禁停宿主进程、禁改插件管理器。'
    }
    if (fedAcceptanceStrict && Array.isArray(fedAcceptance) && fedAcceptance.length) {
      extra += '\n\n【严格验收】上述 JSON 字段全部必填且不得为空；任一缺失将整单判为 acceptance-incomplete。'
    }
    const messageText = FED_GUARD + extra
      + (options.bootstrapHint ? `\n\n${options.bootstrapHint}` : '')
      + (contextText
      ? `以下是之前的对话上下文：\n${contextText}\n\n当前任务：\n${prompt}`
      : prompt)

    // 回退轮：agent 已建成 → 在当前会话切模型，不重新 create。
    if (state.agent) {
      const prior = state.agent
      if (typeof state.agent.model?.select === 'function') {
        try {
          // select 可能是异步的：必须 await，否则 followup 在切模型完成前投出，本轮回退仍跑旧模型（M5）。
          await state.agent.model.select(modelSelection)
          state.switches.push({ ...modelSelection })
        } catch {
          // select 失败（老内核/投影不可用）→ 先 disarm 旧 agent 的 goal，再同一 sessionId 重建。
          // 否则 guard 的 liveAgent.id !== state.agent.id 恒真，旧 agent 的 armed goal 永久残留续跑。
          disarmAgent(state, prior)
          state.agent = null
          state.degradedSelect = true
        }
      } else {
        disarmAgent(state, prior)
        state.agent = null
        state.degradedSelect = true
      }
    }

    // 首轮 / 降级 / create 失败重建：用同一个 sessionId 建 agent，绝不新开会话。
    if (!state.agent) {
      try {
        try {
          state.agent = await createFedAgent(state.sessionId, modelSelection, meta)
        } catch (err) {
          // 0.0.27 autoResumeSession 复用最近 fed- 会话，但该 ID 在对端内核持久化会话表里
          // 可能已存在（如重启后会话仍在），agentLoop.create 是新建语义会抛
          // `session "<id>" already exists`，导致入站全断。降级为同前缀新会话一次。
          if (!String(err?.message || '').includes('already exists')) throw err
          const fresh = `fed-${randomUUID()}`
          state.agent = await createFedAgent(fresh, modelSelection, meta)
          state.sessionId = fresh
          state.sessionRecreated = true
        }
        // 把链挂到 agent，工具层派活时读它续传；挂不上（冻结对象）只降级，不影响主流程。
        try { state.agent.federationVia = state.via.slice() } catch { /* 降级 */ }
        // 派活会话屏蔽内核引导段 + 隐藏/禁用续跑与再派活工具（A1/A2 硬守卫）。
        // 测试版 fail-closed：任何授权（含 full）在硬守卫不可用时拒绝执行，不降级为纯 prompt 约束。
        const guard = installFedExecutionGuards(state.agent, fedAllowedEffects, { allowGuardDegradation })
        try {
          onGuardState?.({
            installed: guard.installed, degraded: guard.degraded,
            reason: guard.reason, probe: guard.probe,
            diagnostics: guard.diagnostics,
            allowedEffects: fedAllowedEffects, allowed: allowGuardDegradation === true,
            at: new Date().toISOString(),
          })
        } catch { /* 状态采集容错 */ }
        if (guard.degraded) {
          try {
            onGuardFailure?.('fed-guard-degraded', {
              reason: guard.reason, allowedEffects: fedAllowedEffects, diagnostics: guard.diagnostics,
            })
          } catch { /* 审计容错 */ }
          if (!allowGuardDegradation) {
            const detailDiag = guard.diagnostics?.length ? `（${guard.diagnostics.join('；')}）` : ''
            const detail = `派活会话硬守卫不可用：${guard.reason}${detailDiag}；升级对端 DSH 内核，或在其设置面板显式开启 allowGuardDegradation`
            return {
              outcome: {
                ok: false, code: 'capability-forbidden',
                detail: detail.length > 400 ? `${detail.slice(0, 399)}…` : detail,
              },
              retryable: false,
            }
          }
        }
      } catch (err) {
        // 不吞异常：脱敏 detail 经 invoke-done → 派活方回执与结果表透出，
        // 否则 create 失败与模型失败都是裸 runtime-error，无法取证（2026-12-26）。
        return {
          outcome: {
            ok: false, code: 'runtime-error',
            detail: `agent-create-failed: ${guardErrorDetail(err)}`,
          },
          retryable: true,
        }
      }
      installGoalGuard(state)
    }

    const agent = state.agent
    try {
      const userMessage = {
        id: randomUUID(),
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
      let abortHandler
      try {
        await Promise.race([
          agent.whenIdle(),
          new Promise((_, reject) => {
            // 0.0.28 可重置 deadline：daemon 续时只更新 deadline.ms，无需中止/重建 agent。
            const check = () => {
              if (deadline && Date.now() >= deadline.ms) {
                reject(new Error('agent-timeout'))
              }
            }
            timeoutTimer = setInterval(check, 500)
            check()
          }),
          signal ? new Promise((_, reject) => {
            if (signal.aborted) return reject(new Error('agent-cancelled'))
            abortHandler = () => reject(new Error('agent-cancelled'))
            signal.addEventListener('abort', abortHandler, { once: true })
          }) : new Promise(() => {}),
        ]).catch(err => {
          abortIfNeeded()
          throw err
        })
      } finally {
        if (timeoutTimer) clearInterval(timeoutTimer)
        // 当 whenIdle/timeout 先完成时移除 abort 监听，避免长生命周期 signal 累积泄漏（L5）。
        if (signal && abortHandler) signal.removeEventListener('abort', abortHandler)
      }

      const events = typeof agent.session?.ownEvents === 'function' ? agent.session.ownEvents() : []
      const text = extractAssistantText(events)
      if (!text) {
        // 只带事件总数与最近事件类型名（固定枚举，不含正文/路径），用于区分
        // 「agent 未执行 (events=0)」与「事件结构不匹配 extractAssistantText」。
        const types = []
        for (let i = events.length - 1; i >= 0 && types.length < 12; i--) {
          const t = events[i]?.type ?? events[i]?.data?.type
          if (typeof t === 'string') types.push(t)
        }
        // 内核 kick() 的 catch 只 dispatch.emit("agent/error") 而不 append 到 session，
        // 真正的模型/请求失败原因在 turn/end.data.reason 里，脱敏后带出供定位。
        let reasonText = ''
        for (let i = events.length - 1; i >= 0; i--) {
          if ((events[i]?.type ?? events[i]?.data?.type) !== 'turn/end') continue
          const reason = events[i]?.data?.reason
          if (reason && typeof reason === 'object') {
            const kind = typeof reason.kind === 'string' ? reason.kind : ''
            const code = typeof reason.error?.code === 'string' ? reason.error.code : ''
            const msg = typeof reason.error?.message === 'string' ? guardErrorDetail(reason.error.message) : ''
            reasonText = `, reason=${kind}${code ? `:${code}` : ''}${msg ? ` (${msg})` : ''}`
          } else if (typeof reason === 'string' && reason) {
            reasonText = `, reason=${guardErrorDetail(reason)}`
          }
          break
        }
        return {
          outcome: {
            ok: false, code: 'runtime-error',
            detail: `empty-assistant-text: events=${events.length}, last=[${types.join(',')}]${reasonText}`,
          },
          retryable: true,
        }
      }
      return { outcome: { ok: true, result: { text, sessionId: agent.id } }, retryable: false }
    } catch (err) {
      const code = err?.message === 'agent-timeout' ? 'timeout'
        : err?.message === 'agent-cancelled' ? 'cancelled' : 'runtime-error'
      // 只有 runtime-error（模型调用失败）可回退；timeout/cancelled 不回退。
      return {
        outcome: {
          ok: false, code,
          ...(code === 'runtime-error' ? { detail: `agent-run-failed: ${guardErrorDetail(err)}` } : {}),
        },
        retryable: code === 'runtime-error',
      }
    }
  }

  return {
    async run(request, emit, signal) {
      // 回执带绝对时间（2026-12-21 用户定）：所有返回路径都带 startedAt/endedAt（ISO 8601）
      // 与可读时钟 + durationMs，daemon 的 invoke-done 帧与上层 invoke 结果原样透传。
      const startedAtMs = Date.now()
      const startedAt = isoTime(startedAtMs)
      const stamp = (result) => {
        const endedAtMs = Date.now()
        return {
          ...result,
          ...(result.ok && result.result ? {
            result: {
              ...result.result,
              startedAt,
              startedAtText: clockText(startedAtMs),
              endedAt: isoTime(endedAtMs),
              endedAtText: clockText(endedAtMs),
              durationMs: endedAtMs - startedAtMs,
            },
          } : {
            startedAt,
            startedAtText: clockText(startedAtMs),
            endedAt: isoTime(endedAtMs),
            endedAtText: clockText(endedAtMs),
            durationMs: endedAtMs - startedAtMs,
          }),
        }
      }
      // 能力门禁：本执行器只认 agent 能力，其它能力由 daemon 上游按 capability 路由。
      if (request.capability !== CAPABILITY) {
        return stamp({ ok: false, code: 'capability-forbidden' })
      }
      if (signal?.aborted) return stamp({ ok: false, code: 'cancelled' })
      const params = request.params ?? {}
      const runDeadline = request.deadline && typeof request.deadline === 'object'
        && Number.isFinite(Number(request.deadline.ms))
        ? request.deadline : { ms: Date.now() + timeoutMs, extended: 0 }
      const prompt = params.prompt
      if (typeof prompt !== 'string' || prompt.trim() === '') {
        return stamp({ ok: false, code: 'invalid-params' })
      }

      // 候选来源优先级：单次显式 params > modelChain > 单模型默认。
      // 显式 sessionId 的续接会话不回退（保持会话语义），只用第 1 个候选。
      const rawSessionId = safeSessionId(params.sessionId)
      // 派活会话强制 fed- 前缀：外部显式 sessionId 也加前缀，否则工具层
      // `startsWith('fed-')` 守卫被绕过 → 被派活方可以再派回原节点形成 A→B→A 死循环。
      // 已是 fed- 前缀（含大写变体）则原样保留，避免重复加前缀破坏续接语义。
      const resumeSessionId = rawSessionId
        ? (/^fed-/i.test(rawSessionId) ? rawSessionId : `fed-${rawSessionId}`)
        : ''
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
      // 整个回退循环固定一个 sessionId：无论切几次模型都在同一会话，绝不 new 一个新会话执行。
      const state = {
        sessionId: resumeSessionId || `fed-${randomUUID()}`,
        agent: null,
        switches: [],
        degradedSelect: false,
        guardInstalled: false,
        offGoalGuard: null,
        goalsSvc: null,
        // 跨节点环检测链：daemon 已把本机 peerId 追加进 via，工具层读 agent.federationVia
        // 续传，任何二次转派（含子 agent）都带链；老内核 agent 对象不可写时只降级。
        // 安全加固：daemon 已限制 MAX_VIA_HOPS=64 且超长直接拒帧，执行层不再截断，
        // 避免第 17 跳起链首 origin 被挤掉导致回环漏检。
        via: Array.isArray(request.via) ? request.via.slice() : [],
      }
      rememberSessionVia(state.sessionId, state.via)
      let lastOutcome = { ok: false, code: 'runtime-error' }
      try {
        for (let i = 0; i < candidates.length; i++) {
          if (signal?.aborted) return stamp({ ok: false, code: 'cancelled' })
          const selection = candidates[i]
          const { outcome, retryable } = await attempt(selection, state, {
            prompt, contextText, signal,
            deadline: runDeadline,
            fedAttachments: params.fedAttachments,
            fedAcceptance: params.fedAcceptance,
            fedAcceptanceStrict: params.fedAcceptanceStrict === true,
            fedAllowedEffects: ALLOWED_EFFECTS.includes(params.fedAllowedEffects) ? params.fedAllowedEffects : 'full',
            onGuardFailure: options.onGuardFailure,
            onGuardState: options.onGuardState,
            allowGuardDegradation: options.allowGuardDegradation === true,
          })
          lastOutcome = outcome
          // 续接会话默认只用第 1 个候选；但跨主机 modelChain 不一致时第 1 个候选可能在
          // 对端内核根本不存在（turn/end.reason = error:UNKNOWN_MODEL），此时允许沿
          // fallbackChain 在同一会话切下一个模型（select，不新建会话），普通失败仍不回退。
          if (resumeSessionId && i === 0 && !outcome.ok
            && String(outcome.detail || '').includes('UNKNOWN_MODEL')
            && fallbackChain.length > 1) {
            candidates = fallbackChain.slice()
          }
          if (outcome.ok) {
            // 只在成功时 emit 正文（失败尝试不 emit，避免重复内容）。
            const text = outcome.result.text
            const acceptance = extractAcceptance(text, params.fedAcceptance)
            // 0.0.27 严格验收：字段缺失/为空直接判未完成，不让「报告已发送」这类交付物蒙混过关。
            if (params.fedAcceptanceStrict === true
              && Array.isArray(params.fedAcceptance) && params.fedAcceptance.length) {
              const check = validateAcceptance(acceptance, params.fedAcceptance)
              if (!check.ok) {
                return stamp({
                  ok: false, code: 'acceptance-incomplete',
                  missing: check.missing,
                  ...(check.acceptance && Object.keys(check.acceptance).length ? { acceptance: check.acceptance } : {}),
                })
              }
            }
            const chunkSize = 240
            for (let j = 0; j < text.length; j += chunkSize) {
              if (signal?.aborted) return stamp({ ok: false, code: 'cancelled' })
              emit({ kind: 'chunk', text: text.slice(j, j + chunkSize) })
            }
            return stamp({
              ok: true,
              result: {
                text,
                sessionId: outcome.result.sessionId,
                ...(acceptance !== undefined ? { acceptance } : {}),
                empty: false,
                capabilities,
                model: selection.model || null,
                provider: selection.provider,
                reasoningEffort: selection.reasoningEffort || null,
                contextChars: contextText.length,
                resumed: !!resumeSessionId,
                sameSession: true,
                ...(state.sessionRecreated ? { sessionRecreated: true } : {}),
                ...(i > 0 ? {
                  fallbackUsed: true,
                  attemptedModels: candidates.slice(0, i + 1).map(c => `${c.provider}/${c.model}`),
                } : {}),
                ...(state.switches.length ? { modelSwitches: state.switches } : {}),
                ...(state.degradedSelect ? { degradedSelect: true } : {}),
              },
            })
          }
          if (!retryable || i === candidates.length - 1) break
        }
        return stamp(lastOutcome)
      } finally {
        // 本轮结束务必摘掉 goal 监听 + 兜底 disarm，防止 agent create_goal 后残留 armed 被续跑。
        cleanupGoalGuard(state)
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
