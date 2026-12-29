# Changelog

## 0.0.36 (2026-12-29)

- **适配 DSH 0.4.0**：DSH 0.4.0-alpha.2 起移除 `ctx.agentLoop.create`，`host/executor.js` 建 agent 改走 `ctx.agents.create({ sessionId, agentOptions, meta })`（返回 `{ agent, dispose }`，取 `agent`），`ctx.get('agents', false)` 动态探测、静态 `inject` 保持 `['webServer', 'agentLoop']` 不变，0.3.x 无 `ctx.agents` 时回落 `ctx.agentLoop.create(sessionId, agentOptions, meta)`；`autoResumeSession` 撞已存在会话的重建同走该路径。`engines.dsh` 由 `>=0.3.0-rc.1 <0.4.0` 放宽为 `>=0.3.0-rc.1`（覆盖 0.3.x / 0.4.x）。文档同步：`docs/TECHNICAL.md` / `docs/TECHNICAL.en.md` 架构与验证状态、`AGENTS.md` §1/§6（新坑位 `0.4.0 移除 agentLoop.create`）、`docs/DETAIL.zh.md` 同名锚点。`npm run check` EXIT=0（全量 `node --check` + 全部 `test/*.mjs` e2e + `npm pack --dry-run`）。

## 0.0.35 (2026-12-26)

- **补 LICENSE 并在 npm 包中声明，同步 GitHub 从站**：仓库与 npm 包此前均缺 license，连锁阻塞多个插件市场收录（含 dshopen.org Issue #1243 要求补 LICENSE 并在已发布包中声明）。新增仓库根 `LICENSE`（MIT，Copyright (c) 2026 westanke163，与 DSH 生态插件一致），`package.json` 补 `license: "MIT"` 与 `author: "westanke163"`，README 中英同步许可说明；GitHub 从站同步至 0.0.35，消除索引因从站落后而停在 0.0.33 的问题。`npm run check` EXIT=0。

## 0.0.34 (2026-12-26)

- **修会话页胶囊浮层无样式并改版为模态弹窗**（issue 本地留档 `调查报告/issue-本地留档-会话页胶囊浮层样式与弹窗改版-20261226.md`，取证见 `调查报告/调查报告-会话页胶囊浮层无样式-20261226.md`）：`client.js` 的 `<style>{css()}</style>` 原只在 `FederationPanel`（`plugins.tab` 设置页）内渲染，未打开设置页的会话里 `StatusCapsule` 注入 `conversation.input.left` / `conversation.composer.dock` 后所有 `.dsh-fed-*` 类均无样式，浮层以裸文本铺在对话区。改为会话页胶囊自身也注入样式（不依赖设置页），浮层改为视口居中的模态弹窗（遮罩 + 卡片 + 关闭按钮 + ESC / 点遮罩关闭），分区整理在线节点（能力小标签、角色徽章、选中高亮）、快速派活、回执与任务板（状态徽章 + 绝对时间）；主题变量仍限白名单。`test/panel-ux.mjs` 补静态契约与真渲染回归，`npm run check` 全绿。随 0.0.34 发布。
- **补审计守卫诊断字段以定位双向派活 fail-closed**（issue 本地留档 `调查报告/issue-本地留档-双向派活守卫fail-closed取证-20261226.md`，取证见 `调查报告/调查报告-双向派活守卫fail-closed-20261226.md`）：`host/audit-log.js` 的 `record()` 原只落 `ts/event/peer/callId/reason`，丢弃 0.0.34 新增的 `diagnostics`（`restrict-threw:` / `guard-threw:` 脱敏摘要），导致跨主机守卫失败无法区分「方法缺席」与「调用抛错」。现非空时写入 `diagnostics`（≤8 条、已脱敏）；不改守卫逻辑与对外契约。`test/dispatch-guard-diagnostics.mjs` 补第 9 组回归，`npm run check` 全绿。随 0.0.34 发布。
- **修守卫方法解构丢失 this 绑定导致双向派活 fail-closed**（issue 本地留档 `调查报告/issue-本地留档-守卫方法解构丢失this绑定-20261226.md`）：审计补录后拿到真实异常 `restrict-threw: Cannot read properties of undefined (reading 'ctx')` 与 `guard-threw: Cannot read properties of undefined (reading 'guards')`；根因是 `host/executor.js` 的 `installFedExecutionGuards` 把 `actx.tools.restrict` / `actx.tools.guard` 解构后裸调，丢失 Cordis `createTraceable` 提供的 agent scope receiver，`dsh-tools` 的 `restrict()` 读 `this.ctx`、`guard()` 读 `this.guards` 必抛 TypeError，M9 fail-closed 拒绝入站并撤回 `dispatch-guard-v1`，形成双向自锁。改为通过 `tools.restrict(...)` / `tools.guard(...)` 保留 receiver；`test/dispatch-guard-diagnostics.mjs` 补第 10 组 `this` 敏感回归，`npm run check` 全绿。随 0.0.34 发布。
- **补 executor 异常脱敏 detail 透传（消除 runtime-error 诊断盲区）**（issue 本地留档 `调查报告/issue-本地留档-executor异常吞没诊断盲区-20261226.md`）：`host/executor.js` 的 `agentLoop.create` catch 空吞异常，空正文与运行异常也不带 `detail`，导致对端立即失败只回裸 `runtime-error`（daemon 与工具层已具备 `detail` 透传能力）。三处补 `agent-create-failed: …` / `agent-run-failed: …` / `empty-assistant-text`（复用 `guardErrorDetail()` 脱敏、限长 120 字，不回显宿主绝对路径）。`test/dispatch-guard-diagnostics.mjs` 补第 11 组回归，`npm run check` 全绿。随 0.0.34 发布。
- **补 daemon onInvoke 异常脱敏 detail（堵住最后一条裸 runtime-error 路径）**（同上 issue 补充取证）：win10 装 607728b6 后仍立即回裸 `runtime-error`、无 `[失败原因]`，而 `host/daemon.js:1235` 的 `onInvoke` catch 同样空吞异常，`transport.send` catch 也不带 detail；若异常发生在 `targetQueue.run` / `executor.run` 外层或 daemon 内部，executor 的 detail 根本进不了帧。两处补 `invoke-internal-error:` / `transport-send-failed`（复用同口径脱敏，不回显路径），第 12 组回归 PASS，`npm run check` 全绿。随 0.0.34 发布。
- **修 `index.js` 的 `invoke()` 丢弃对端 detail（真正的断链点）**（同上 issue 三次取证）：win10 17:59:51 重启并确认运行含 `invoke-internal-error` 的新包后，18:00:51 派活仍无 `[失败原因]`；逐行复核发现 `index.js:1156-1167` 的失败 `entry` 与 `:1184-1193` 的 `!ok return` 均未带 `result.detail`，`recordResult` 随之丢 detail。对端 `invoke-done` 与 `host/daemon.js:1043` 的透传全被本机 `invoke()` 截断，而第 8 组回归只测 daemon 层与 schema/render 字符串，形成假绿。两处补 `...(typeof result.detail === 'string' ? { detail: result.detail } : {})` 并加断言，`npm run check` 全绿。随 0.0.34 发布。
- **修 `autoResumeSession` 复用已存在 session 导致入站全断**（issue 本地留档 `调查报告/issue-本地留档-executor异常吞没诊断盲区-20261226.md` 四次取证）：detail 链路打通后拿到真实异常 `agent-create-failed: session "<redacted>" already exists`（内核 `dsh-session-store/lib/index.js:1266`）。0.0.27 自动续接让同 target 复用 `federation-sessions.json` 最近 `fed-` ID，但 `executor.js` 用 `agentLoop.create` 新建语义，win10 端该持久化会话重启后仍在 → 每次入站必抛 `already exists`。改为捕获 `already exists` 时降级新建同 `fed-` 前缀会话一次并标 `sessionRecreated:true`，守卫与防回环不变；第 13 组回归 PASS，`npm run check` 全绿。随 0.0.34 发布。
- **修续接会话撞 UNKNOWN_MODEL 无回退导致入站全断**（同上 issue 七次取证闭环）：`turn/end.data.reason` 脱敏摘要给出 `error:UNKNOWN_MODEL (pi-ai provider "workbuddy" has no configured model "hy4flash-free")`。跨主机 `modelChain` 不一致时，续接会话（`executor.js:704`）只取首候选且禁止回退 → 每次 `UNKNOWN_MODEL`。改为仅对 `UNKNOWN_MODEL` 特例允许沿 `fallbackChain` 在同一会话 `model.select` 切下一个，普通失败不回退语义不变；`test/model-fallback.mjs` 新增 `resume-unknown-model` 回归，`npm run check` 全绿。随 0.0.34 发布。

- **修 0.0.33 派活守卫异常吞没的诊断盲区**（issue 本地留档 `调查报告/issue-本地留档-20261223-guard-catch诊断盲区.md`，完整对账见工作区 `调查报告-联邦协同成员检查-20261223.md`）：三端同为 DSH `0.3.0-rc.3` + `dsh-federation@0.0.33` 时，接活端首次入站派活仍 M9 fail-closed 并撤回 `dispatch-guard-v1`；`host/executor.js` 的 `installFedExecutionGuards` 用空 `catch {}` 吞掉 `restrict()` / `guard()` 异常，与宿主沙箱 `kernelGuardProbe` 恒双 false 叠加，无法区分「工具缺席」和「调用抛错」。改为捕获两处异常，经 `guardErrorDetail()` 脱敏（剥离宿主绝对路径与长随机串、限长 120 字）后收集为 `diagnostics`（`restrict-threw:` / `guard-threw:`），保持固定 `reason` 与 `capability-forbidden` 不变，透传到 `onGuardState`、`onGuardFailure('fed-guard-degraded')`、fail-closed `detail`（≤400 字）及 `/federation/diagnostics` 的 `dispatchGuard` 文案。同批修派活失败回执丢 `detail`：`host/daemon.js` 接收 `invoke-done` 失败帧时透传 `framed.detail`（≤400 字），`federation_dispatch` / `federation_result` 输出与渲染补 `detail` 并修正 `unsupported-capability` 误导文案。`test/dispatch-guard-diagnostics.mjs` 补第 7/8 组回归，`npm run check` EXIT=0（全量语法 + 52 套 e2e + pack）。随 0.0.34 发布。

## 0.0.33 (2026-12-23)

- **修 0.0.32 派活守卫探测自锁**（issue 本地留档 `调查报告/issue-本地留档-20261223-guard-probe-deadlock.md`，完整调查见工作区 `调查报告-联邦成员系统自检派活失败-20261223.md`、`调查报告-本机系统自检-20261223.md`）：0.0.32 启动期 `ctx.get('tools')` 探测 `restrict`/`guard`，但 cordis 宿主沙箱 `sandboxTools` 刻意只暴露 `register`/`schemas`/`get`，导致两端 hello 均不宣告 `dispatch-guard-v1`，而派活前置 `dispatchGuardMissing` 又拒绝未宣告的对端，形成双向自锁（两边同为 0.3.0-rc.3 + 0.0.32 仍无法派活，不是升级内核能解决）。改为由执行期 `agent.ctx.tools` 的 `installFedExecutionGuards` 强制把关：启动期乐观宣告 `dispatch-guard-v1`，首次派活实测装不上硬守卫时由 `onGuardState` 立即撤回能力位并 fail-closed；`/federation/peers` 的 `self.capabilities` 改走 `capabilitiesForGuard()` 与 hello 一致；诊断文案说明宿主沙箱仅供诊断、执行期以 `agent.ctx.tools` 为准。另修 `test/retry-inflight.mjs` 固定端口 44250 改用 `pickFreePort()`。保留硬守卫与 fail-closed、不改内核沙箱、无需开启 `allowGuardDegradation`；`test/dispatch-guard-diagnostics.mjs` 补 cordis 宿主沙箱运行时回归，`npm run check` EXIT=0（52 套 e2e + pack，113 处 PASS）。随 0.0.33 发布并推送 Gitee/AtomGit；双端须同步升级。

## 0.0.32 (2026-12-23)

- **修 cordis 未注入属性导致插件激活失败**（issue 本地留档 `调查报告/issue-本地留档-私密会合token自动派生authToken-20261223.md`）：0.0.31 的 `kernelGuardProbe` 直接用 `ctx.tools?.restrict`，而 cordis 对未 inject 的属性访问直接抛 `cannot get property "tools" without inject`，导致 `include:federation-panel` 激活失败。改为 `try { ctx.get('tools') }` 安全探测，缺席时保守判定无守卫并由首次派活复核 `agent.ctx.tools`；`test/dispatch-guard-diagnostics.mjs` 补 cordis 式 ctx 回归。`npm run check` 全绿（52 套 e2e + pack）。随 0.0.32 发布并推送 Gitee/AtomGit；双端须同步升级。

## 0.0.31 (2026-12-23)

- **从私密会合仓 token 自动派生联邦 authToken，免手填**（issue 本地留档 `调查报告/issue-本地留档-私密会合token自动派生authToken-20261223.md`）：`host/crypto.js` 新增 `deriveAuthToken(sourceToken, scope)`（HKDF-SHA256 + 固定 salt + `dsh-federation-frame-auth-v1|<scope>` info，输出 64 hex，单向且按会合域隔离）；`index.js` 在 `gitTokenLoaded` 解析后，若未显式填 `authToken`，按会合后端从 `gitToken` 或 `rendezvousToken` 派生，两端共享同一私密会合 token 即自动一致，无需用户手填或修改配置。显式 `authToken` 仍优先，无私密仓 token 时保持 fail-closed；`/federation/config` 与 `/federation/diagnostics` 只报 `authTokenSource` 类别（`config`/`derived:git`/`derived:rendezvous`/`none`），不回显明文，面板文案同步说明自动派生。不改 `FED2.` 帧格式与 H1 握手顺序。新增 `test/auth-token-derivation.mjs`；`npm run check` 全绿（52 套 e2e + pack）。随 0.0.31 发布并推送 Gitee/AtomGit；双端须同步升级。

## 0.0.30 (2026-12-23)

- **派活硬守卫诊断漏报与能力位前置协商**（issue 本地留档 `调查报告/issue-本地留档-派活守卫诊断与能力协商-20261223.md`）：①`host/executor.js` 的 `installFedExecutionGuards` 返回 `probe`（`restrict`/`guard` 探测布尔），`createAgentExecutor` 新增 `onGuardState` 回调，fail-closed 回执附 `detail` 说明缺席原因与修复路径；`host/daemon.js` 的 `invoke-done` 失败分支透传 `detail`。②`index.js` 的 `/federation/diagnostics` 改读常驻内存守卫状态并打印 `reason` 与内核探测结果，`auditLogDir` 留空时不再假 `ok`；启动期无损探测 `ctx.tools.restrict`/`guard`（只探类型、不调用），首次派活以 `agent.ctx.tools` 复核。③`host/capabilities.js` 新增只增能力位 `dispatch-guard-v1`，`host/daemon.js` 支持按探测结果装配并动态重播 hello；派活前 `dispatchGuardMissing` 前置拒绝 `unsupported-capability` 并给出升级内核或显式开启 `allowGuardDegradation` 的指引。M9 默认 fail-closed 与 `allowGuardDegradation` 语义不变。新增 `test/dispatch-guard-diagnostics.mjs`、更新 `test/capabilities.mjs` 与 `test/team-management.mjs` 替身；`npm run check` 全绿（51 套 e2e + pack）。随 0.0.30 发布并推送 Gitee/AtomGit；双端须同步升级。

- **按 win10 0.0.29 安全复审报告全量修复 R1–R12**（issue 本地留档 `调查报告/issue-本地留档-20261223-r1-r12.md`，完整报告见工作区 `调查报告-dsh-federation-0.0.29安全复审-20261223.md`）：**R1** `host/iroh-tunnel.js:160` `waitForLocalPort` 异常路径套 `redactTicket` 并补真实异常路径回归；**R2** `FED_PROFILE_WRITE_DENIED` 纳入 `run_code`/`cua_run_code`/`codebuddy_ask`；**R3** 工具层 via 上限 16→64，REST `/federation/invoke` 前置本机 peerId 并校验 `x-dsh-session-id`；**R4** iroh/mesh 强制 `authToken`、已绑定 socket 的后续 hello 仍校验 token；**R5** CI `MIRROR_PAT` 改一次性 `http.extraheader` 传凭据，不写 `.git/config`；**R6/R7** 会合服务默认回环绑定、禁静默开放模式、token 恒定时间比较与 Header 认证；**R8** 下载器仅允许同 origin 重定向、REST 下载不回绝对路径；**R9** 同名文件不静默覆盖（`-2` 序号 + `wx`）、结果/历史落盘权限收紧 `0o600`；**R10** 审计只记脱敏错误类别、`FED_DEBUG` 脱敏、显式 iroh 二进制校验与 sha256 可选校验（后续 M4 起钉扎不匹配改为 fail-closed）；**R11** `client.js` 引用标签白名单转义；**R12** 5 套测试改 `resolveIrohBinary()` 动态探测 + 平台资产分支，模拟无 `IROH_SERVE_BIN` 全量通过。`npm run check` 全绿（50 套 e2e + pack，99 处 PASS）。随 0.0.30 发布并推送 Gitee/AtomGit；双端须同步升级。

- **本地再次安全复审 H1/H2 与 M3–M6 全量修复**（issue 本地留档 `调查报告/issue-本地留档-20261223-h1-m6.md`，完整报告见工作区 `调查报告-dsh-federation本地安全复审-20261223.md`）：**H1** `LocalTcpTransport` 未认证连接不再收到任何帧（含 `authToken`），改由拨号方先发带 token hello、服务端校验通过后才回发服务端 hello，`broadcast` 只写已绑定 socket；**H2** `FED_PROFILE_WRITE_DENIED` 补真实内核工具名 `bash`/`pwsh`/`shell`/`exec`/`str_replace_editor`；**M3** `executor` 维护有界 `sessionId→federationVia` 注册表，REST `/federation/invoke` 带 session 标识时以注册表可信 via 为准、不信任 `body.via`；**M4** `IROH_SERVE_SHA256` 不匹配即 fail-closed 且透出 logger，`IrohTunnel` 与 config 诊断传 logger；**M5** `resultStoreDir='none'` 按禁用口径处理、初始化 `chmodSync` 收紧既有落盘文件权限；**M6** `tools.restrict` 剔除 PTC 保留名 `run_code` 并叠加执行期 `tools.guard` 双层硬守卫。补真实运行时回归（认证前不泄露 token、REST 会话 via、sha256 钉扎、权限收紧）；`npm run check` 全绿（50 套 e2e + pack，102 处 PASS）。随 0.0.30 发布并推送 Gitee/AtomGit；H1 改了握手顺序，双端须同步升级。

## 0.0.29 (2026-12-23)

- **按用户「现在是测试版本，能改则改。功能完整就好，不用向前兼容」移除上一轮全部兼容保留项**（issue 本地留档 `调查报告/issue-本地留档-20261223-compat-off.md`）：①**M3 密钥派生**：`host/crypto.js` 改 `scryptSync` 主密钥 + 每帧随机 16B salt / `hkdfSync` 帧密钥，线格式升 `FED2.<salt>.<iv>.<tag>.<ct>`，明文与旧 `FED1.` 一律拒绝；②**M10 抗重放**：`LocalTcpTransport` 每连接 4096 条有界密文帧窗口，重复帧写审计 `cipher-replay`；③**M4 入站文件门禁**：`fileAuthRequired` 默认 `true`（显式 `false` 关闭），入站 `file-offer` 必须过高危权限门禁；④**M9 full 授权 fail-closed**：`installFedExecutionGuards` 依次尝试 `tools.restrict` 与 `tools.guard` 执行期硬拒绝，两者皆无则含 `full` 在内全部收敛 `capability-forbidden`，保证内核缺少 `restrict` 时仍能派活；⑤**结算索引归属**：`invoke-results-query` 按 `settledOwnerByCallId` 过滤 `owner === from`，任务板仍可读自己派给对端的结算。同步四份双语文档、`cordis.patch.yml` 与 20 个测试替身（补真实内核 `agent.ctx.tools`）；`npm run check` 全绿（50 套 e2e + pack，97 处 PASS）。随 0.0.29 发布并推送 Gitee/AtomGit；`FED2.` 不向前兼容，双端须同步升级。

### 同批：安全审查加固

- **按双端安全审查报告加固，不影响功能完整**（issue 本地留档 `调查报告/issue-本地留档-20261223.md`）：①**H1 入站帧归属**：`settledByCallId`/`IdempotencyStore` 记归属 peer，`invoke-reconcile`/`invoke-status`/`invoke-cancel` 按归属执法，跨 peer 核对回 `ok:false` + `capability-forbidden`，取消写审计 `invoke-cancel-denied`；②**H2 幂等键命名空间**：`sha256(from + \0 + clean)` 杜绝跨 peer 重放/抢占；③**H3 read-only 禁单**：包含 `FED_PROFILE_WRITE_DENIED` 并补 `run_code`/`cua_run_code`/`codebuddy_ask`；④**中低危**：direct 非回环缺 authToken 拒启（诊断路由仍可达并报 error）、token 恒定时间比较与 8s 握手超时、via 不截断、hello 画像净化、iroh ticket 脱敏、MeshManager 透传 `blockedPeers`、config 不回 token 文件路径、文件发送 realpath 校验、loop-guard 64 跳、CI 资产名 basename 校验。本轮保留的 `sharedSecret` 派生与 `fileAuthRequired` 默认值已在下一条测试版加固中移除。新增 `test/security-hardening-20261223.mjs` 并更新 `test/reliability-fixes.mjs`；`npm run check` 全绿（50 套 e2e + pack）。随 0.0.29 发布。

## 0.0.28 (2026-12-23)

- **超时透传、进度可见与运行期续时、通用本机自举**（2026-12-23 联邦实测与双方报告合并方案，issue 本地留档 `调查报告/issue-本地留档-联邦超时进度与自举改造-20261223.md`）：①**B 单次超时透传**：`invoke` 帧发/收 `timeoutMs` 并传给对端 `executor.run` 的可重置 `deadline`，解决「本地 300s、对端仍 90s」误判；②**D1 进度可见**：`taskProgress`/`statusSnapshot`/`invoke-status-resp` 增 `chunkCount`/`lastEventAt`/`deadlineMs`/`remainingMs`/`extendedCount`，`federation_status` 增 `followMs` 进度时间线；③**D2 运行期续时**：新增 `invoke-extend`/`invoke-extend-resp` 帧与能力位 `extend-v1`、工具 `federation_extend`（加入 `FED_DENIED_TOOLS`），仅原派活方可续，`1000–3600000ms`/次、≤5 次、≤30 分钟、固定码 `invalid-params`/`busy`、审计 `invoke-extended`；④**后台会话续接**：`wait:false` 成功也写 `rememberSession`；⑤**E 通用本机自举**：`bootstrapLocalEnvironment()` 按 `process.platform` 动态探测并写本机 `var/federation-env.json`，`hello` 只报布尔 `bootstrapReady`，不固化任何主机/路径/端口（工程宪法新增 §1.3）；⑥`test/loop-chain.mjs` 改动态端口消除固定端口 EADDRINUSE。回归 `test/dispatch-progress.mjs` 与 `test/capabilities.mjs`；`npm run check` 全绿（49 套 e2e + pack）；随 0.0.28 发布并推送 Gitee/AtomGit。

- **0.0.27 双端上线后修订**（2026-12-22 用户「上线中观察到的事实…如需改源码的改了 本地提交」）：①**reconcile / 迟到回填时钟统一**：`normalizeDispatcherClock` 把来自对端的结算记录换算到发起端时钟（主 `startedAt`/`endedAt`/`durationMs` 取本机，对端时间保留 `remoteStartedAt`/`remoteEndedAt`），覆盖 `onLateResult`、`federation_dispatch {reconcile:true}` 与 `federation_result {reconcile:true}` 三条回填路径，补齐 0.0.27 遗漏；②**守卫降级可观测与可配置**：`allowGuardDegradation` 加入设置面板可编辑白名单，`/federation/diagnostics` 新增 `dispatchGuard` 检查项，报告 `tools.restrict` 缺席导致的 fail-closed 降级次数与放宽建议；③**测试隔离**：0.0.27 默认幂等落盘放在 `FederationDaemon` 构造层，导致直接构造 daemon 的测试共用 `var/federation-idem`、固定 `callId` 跨用例重放污染；改为 daemon 自身默认纯内存、由 `index.js` 装配层注入 `var/federation-idem`（生产默认落盘不变）。回归 `test/reliability-fixes.mjs` 新增 #8 时钟换算断言；`npm run check` 全绿（47 套 e2e + pack，91 处 PASS）。仅本地提交，未发版、未推送。

## 0.0.27 (2026-12-22)

- **全量可靠性修正**（2026-12-22 用户「两边结论合并成一份完整报告后按照报告完成全量修正」）：合并本机 3 次与 win10 5 次派活记录、对照 0.0.26 源码修 7 项核心缺陷与 3 项补充问题。①**HMR/卸载在途收尾**：`daemon.close('reload-interrupted')` 把在途 outbound 结算写 `onSettled` 落盘，入站幂等表同步落 `reload-interrupted`，对端重放不再悬挂；②**结算落盘与迟到回填**：幂等/历史/结果表默认落盘 `var/federation-idem`、`var/federation-invoke`、`var/federation-results`（显式 `'none'` 才禁用），所有派活含 `wait:true` 超时入结果表，`lateWatchers` 回填迟到 `invoke-done`，新增 `invoke-reconcile`/`invoke-reconcile-resp` 按 callId/幂等键主动核对不重派、`invoke-results-query`/`invoke-results-resp` 跨节点结果索引；③**串行队列下移 daemon 入站层**：抽出 `host/target-queue.js`，出站按 target、入站按本机身份单键串行，统一覆盖工具层、REST `/invoke`、`/invoke/batch`、`/invoke/stream`、@成员快捷派活（契约变化：REST batch 同 target 由并发改串行，进度/核对帧不排队，满队列回 `busy`）；④**会话续接与跨节点任务板**：`recentSessions` 落盘 `var/federation-sessions.json` 自动续接最近 `fed-` 会话，结果表 `index.json` 重启回放，`federation_tasks {includeRemote:true}` 合并在线 peer 在途与最近结算索引；⑤**严格验收**：`acceptanceStrict` 要求全部字段存在且非空，否则 `acceptance-incomplete` + `missing`；⑥**副作用分级与 fail-closed**：`profile-write` 追加越界工具禁用，非 `full` 授权在 `tools.restrict` 缺席时拒绝执行并写审计 `fed-guard-degraded`；⑦**能力门控与时钟统一**：hello 追加 `dispatch-v2`/`dispatch-v3`（只增不撤），`checkDispatchFeatures` 派前校验（严格回 `unsupported-capability`，默认显式降级并标 `capabilityDegraded`），回执主时间统一发起端时钟、对端时间另放 `remoteStartedAt`/`remoteEndedAt`。同步 `host/transport.js` typedef、`docs/DETAIL.md` + `docs/DETAIL.zh.md`、`docs/TECHNICAL.md` + `docs/TECHNICAL.en.md`、`cordis.patch.yml` 注释；新增 `test/reliability-fixes.mjs`、更新 `test/capabilities.mjs` 与 `test/third-batch.mjs`；`npm run check` 全绿（47 套 e2e + pack，85 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-全量可靠性修正-20261222.md`，完整报告见工作区 `调查报告-dsh-federation全量缺陷与修正报告-20261222.md`。

## 0.0.26 (2026-12-22)

- **第三批架构改进**（2026-12-22 用户「把剩余第三批也全部改完」）：只增字段、不改 wire 语义、固定失败码不变。①**附件随任务绑定**：`federation_dispatch` 增 `attachments`，派前经 `fileTransfer` 分片送达、invoke 帧只带 `{name,size,sha256}` 元数据、对端注入附件清单并提示 `federation_file read`、回执带 `artifactRefs`；②**结构化验收回执**：`acceptance` 传 `params.fedAcceptance`，对端输出 JSON 代码块，经 `extractAcceptance` 按字段收敛成回执 `acceptance`；结果落盘 `var/federation-results/index.json`，`federation_result` 可按 `idempotencyKey`/`sessionId` 检索；③**副作用权限分级**：`allowedEffects`（read-only/profile-write/full）→ `params.fedAllowedEffects`，`read-only` 通过 `deniedToolsFor` 动态追加写类工具禁用并附授权提示；④**每 target 串行队列**：导出纯工厂 `createTargetQueue`（每 target 最多 8、全局 128），仅作用于 dispatch 工具层，REST batch 并发语义不变。协议先改 `docs/DETAIL.md` + `docs/DETAIL.zh.md` + `host/transport.js` + `host/types.js`；回归 `test/third-batch.mjs`；`npm run check` 全绿（47 套 e2e + pack，78 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-第三批架构改进-20261222.md`。
- **第二批工具能力补齐**（2026-12-22 用户「对照总结的问题继续修」）：按统一总结待办组修 3 项，均向后兼容、不改 wire 语义。①**B2 执行端读不到文件**：`federation_file` 新增只读 `action:'read'`，按安全文件名读已收 UTF-8 文本（≤64KB），返回 `{ok,name,size,text}`；超 64KB 回 `payload-too-large`、非 UTF-8 回 `invalid-params`、路径穿越/不存在回 `not-found`，不回显绝对路径。②**#6/#1 版本画像与工具边界**：hello / peers 画像新增 `dshVersion`、`pluginVersion`、`permissionMode`、`fedDeniedTools`（只含版本号与工具名，不含路径/IP/令牌），`membersPrompt` 说明 `env.tools` 为主机探测、`fedDeniedTools` 为联邦硬禁、真实可见集由宿主内核决定。③**#3 会话续接**：`federation_dispatch` 暴露可选 `sessionId` 透传 `params.sessionId`，复用内核已支持的 `fed-` 续接能力，避免多轮追问新建会话。回归 `test/conversation-tools.mjs` / `test/member-environment.mjs` / `test/background-dispatch.mjs`；`npm run check` 全绿（46 套 e2e + pack，77 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-第二批工具能力补齐-20261222.md`。

## 0.0.25 (2026-12-22)

- **联邦使用问题改良**（2026-12-22 用户「开始修 issue，能发就发发不了不强求」）：按实际协作踩坑修 4 类。①**文件回传**：`file-transfer.list()` 每项带绝对路径 `path`、manifest 按 name 去重（同名只留最新），`federation_file` 工具 render 显示路径与收到时间、description 补默认落地目录；②**后台结果**：`asyncResults` 结算时按 callId 落盘 `var/federation-results/<callId>.json`（可配 `resultStoreDir`、callId 安全字符集防注入），`federation_result` 加 `fullText` 参数、每项带 `resultPath`、render 去 `slice(0,200)` 改摘要+路径，绕开 tool 输出截断；③**超时语义**：`daemon.dispatch` 支持单次 `request.timeoutMs`（1000–3600000ms）覆盖 90s 全局，`federation_dispatch` 加 `timeoutMs` 参数透传并剔除污染 agent 参数，timeout 标 `status:'timeout-pending'`、peer-not-found 标 `peer-offline`（固定码不变）、render 提示「勿直接重派」；④**FED_GUARD 软约束**：加「严格按任务范围执行、不做 prompt 外副作用」，`federation_status` 描述补「agent 结束≠文件已到，收件以 federation_file list 为准」。新增断言于 `test/file-transfer.mjs` / `test/background-dispatch.mjs` / `test/reliability.mjs` / `test/fed-contradictions.mjs`；`npm run check` 全绿（node --check + 46 套 e2e + npm pack --dry-run，77 处 PASS）。Gitee issue 未发：token 通过 `/user` 鉴权但 POST issues 返回 `project or enterprise`（缺 issues 写权限），按用户「不强求」写本地留档 `调查报告/issue-本地留档-*` 待补发。
- **对照 win10 执行反馈修引导**（2026-12-22 用户「对照修复」）：dsh-win10 从被派活方视角反馈本次会话 58 个 fed-* 会话的问题（`fed-exec-feedback-win10.md`）。FED_GUARD 文案不同步（0.0.21 已修）、禁派生 subagent（已含）、90s 超时（上条已修）均为历史会话现象，无需再改。当前仍存在的以工具描述引导修正：`federation_file` 描述与 path 参数明确列出允许的 roots（会话 cwd / 配置默认目录 / 文件接收目录），说明 Downloads/Desktop 等绝对路径即使绝对也被拒、需先复制进 cwd（失败仍只回固定码不回显路径）；`federation_dispatch` 描述加三条引导——长任务用 `wait:false` + `federation_status` 轮询、派活前核对目标状态避免重复升级/安装、避免对同一目标并发派活（新任务会替换/dispose 在途会话）。并发 dispose 根因在内核 agentLoop 层、插件无法硬控，且 batch `['B','B']` 要求同 target 并发成功，故不硬拒绝；进度机制（chunk → `taskProgress.lastText` → `federation_status` pull）已存在，引导派活方主动查。纯文案改动，`npm run check` 全绿（46 套 e2e + pack，77 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-win10反馈对照修复-20261222.md`。

## 0.0.24 (2026-12-22)

- **npm 仓库映射对齐 GitHub**（2026-12-22 用户「改」）：`package.json` 的 `homepage` / `repository` / `bugs` 由 Gitee 改为 `https://github.com/westanke/dsh-federation`，让各插件市场按 npm 包元数据反查 GitHub 源码时能对上；Gitee 主仓与 AtomGit 备仓不变，README 与功能零改动。同步更正 0.0.23 发布状态。

## 0.0.23 (2026-12-22)

- **团队成员管理与任务板**（2026-12-22 用户「做」→「加可视化」）：把在线对端当本机智能团队成员管理。①新增 `federation_team`（list/set/remove）：角色/职责是本机视角【本机设置】，有界 64 条，落盘 `var/federation-team.json`（可配 `teamStoreDir`），不跨主机同步；②`federation-peers` system prompt 对每个成员追加 `role`/职责，让本地 agent 知道派给谁；③新增 `federation_tasks` 任务板：合并 `daemon.statusSnapshot()` 在途任务与 `asyncResults` 已完成结果，按 `callId`/`peer`/`role`/`status` 过滤；④`federation_team`/`federation_tasks` 加入派活会话 `FED_DENIED_TOOLS`，防被派活方反向管理；⑤面板顶部「智能团队」可视化成员卡（角色/职责编辑）+ 任务板；输入框工具行与输入框下方状态条统一 `border-radius:999px` 胶囊样式，浮层带角色徽章与任务板；本机管理面新增 `/federation/team` 与 `/federation/tasks`。新增 `test/team-management.mjs` + `test/team-ui-api.mjs`，`npm run check` 全绿（46 套 e2e 退出码 0）。issue 本地留档 `调查报告/issue-本地留档-团队成员管理与任务板-20261222.md`。

## 0.0.22 (2026-12-22)

- **后台派活 + 结果回收**（2026-12-22 用户「把对端当智能团队成员、执行时不要卡在等待界面」）：`federation_dispatch` 新增 `wait?: boolean`（默认 true 保持同步语义）。`wait:false` 时立即返回 `{ok:true, status:'pending', callId}`，`invoke()` 在后台继续跑，本地 agent 不被工具调用阻塞；结算结果写入有界内存表（200 条 FIFO），新增 `federation_result`（按 callId 或最近列表）事后取回。派活会话 `FED_DENIED_TOOLS` 纳入 `federation_result`。新增 `test/background-dispatch.mjs`，`npm run check` 全绿（44 套 e2e 退出码 0）。issue 本地留档 `调查报告/issue-本地留档-后台派活与结果回收-20261222.md`。
- **修复房间广播 `federation_room list` 读不到消息**（2026-12-22 用户报新 bug）：`roomStoreDir` 留空时消息只在内存环形缓冲，`federation_room list` 却只读 `roomStore.read()`（磁盘），导致 `send` 成功但本机/对端 `list` 都为空，无法验证送达。现统一读口径：内存 + 可选落盘合并，按 `(roomId,peerId,sequence,time)` 去重、按时间排序；`/federation/room/rooms` 同步纳入内存房间。双 daemon loopback 实测入站 `room` 帧确实到达 `subscribeRoom`，证明此前是读路径 bug 而非广播未送达。默认仍不强制落盘，开启 `roomStoreDir` 只影响持久化。新增 `test/room-list.mjs`（默认内存可见 + 落盘合并去重 + 房间列表一致），`npm run check` 全绿（43 套 e2e 退出码 0）。issue 本地留档 `调查报告/issue-本地留档-房间广播list读不到内存消息-20261222.md`。

## 0.0.21 (2026-12-22)

- **派活约束同类矛盾全修**（2026-12-22 用户「全修」）：按《调查报告-派活约束同类矛盾排查-20261222.md》修 7 处。①派活 agent 的 `agent.ctx` 装作用域级硬守卫：`tools.restrict({deny})` 隐藏并禁止 `create_goal`/`update_goal`/`schedule_*`/`subagent`/`subagent_fork`/`workflow`/`ralph`/`team_task_create`/`federation_dispatch`，同名 `systemPrompt.section` 空文本覆盖内核 `tool:goal`/`tool:schedule`/`tool:workflow`/`tool:ralph`/`tool:subagent`/`team:policy` 引导段（普通会话零影响）；②`federation_dispatch`/`federation_status` 描述中性化；③`@成员` `matchEnter` 拒 `fed-` 会话、请求带 `sessionId`，REST `/federation/invoke` fail-closed 并透传 `via`；④失败回执工具渲染补绝对时间；⑤`cordis.patch.yml` 默认对齐 `iroh`/`git`；⑥移除 `name` 可编辑项与「房间码」残留；⑦明确 `decide()` 入站高危门禁与出站 `federation_file` 策略边界。新增 `test/fed-contradictions.mjs`，`npm run check` 全绿（42 套 e2e 退出码 0）。issue 本地留档 `调查报告/issue-本地留档-派活约束同类矛盾全修-20261222.md`。
- **派活执行约束按会话条件注入 system prompt**（2026-12-22 用户「做」）：此前 `FED_GUARD` 只以 user message 前缀注入派活会话，而 system prompt 的 `federation-peers` 仍写「可派活」，两套相反指令并存且与任务正文同 role。现把 `FED_GUARD` 提到 `host/executor.js` 模块级导出，executor 与 `index.js` 共用单一文案；`federation-peers`（order 600）对派活会话返回空串，新增 `federation-exec-guard`（order 590）对派活会话返回 `FED_GUARD`，判定复用工具层 `isFederationDescendant(session?.id, session?.header, subagentParents)`（含多代子 agent 谱系与 header 兜底，session 缺席 fail-closed），子 agent 也一并覆盖。executor 首条 user message 前缀保留兜底，硬守卫全部不动。新增 `test/fed-guard-prompt.mjs`（真正调用 `apply()` 逐场景断言）；同步 `docs/DETAIL.md`/`DETAIL.zh.md`、`docs/TECHNICAL.md`/`TECHNICAL.en.md`、AGENTS.md 坑位索引。issue 本地留档 `调查报告/issue-本地留档-派活约束system-prompt条件注入-20261222.md`。

## 0.0.20 (2026-12-22)
- **面板只保留设置页，派活/房间/文件移到会话页**（2026-12-22 用户定：「人类都不从那个页面派活，都是在会话里做的；除设置外的事情都不在那个界面操作；取消或删除除设置页的其他页面」）：`client.js` 的 FederationPanel 删除 `tab` 状态与 tab 栏、派活/房间/文件三个分区的 state/handler/JSX/STRINGS/CSS，面板直接铺开设置内容；`plugins.tab` 仍为 root scope。
- **会话页增强**（用户同批选中的三项）：①`@成员 任务` 派活回执拼「开始于/完成于/耗时」绝对时间（与 `federation_dispatch` 工具一致，成功/失败两条路径都带）；②输入框左侧状态胶囊改为可点击浮层——列在线节点（含能力标签）、选节点填任务快速派活（走非流式 `/federation/invoke`，回执带绝对时间），下方状态条胶囊仍纯展示；③新增 `federation_room`（send/list，走 `daemon.roomSend` 帧）与 `federation_file`（send/list/remove，走 `fileTransfer` 帧）两个 agent 工具，复用外层 `isFileSendAllowed` 路径白名单 + 体积上限 + 文件名安全 + 失败不回显路径；房间/文件能力不再依赖面板。
- **同步**：`isFileSendAllowed` 路径白名单从 REST effect 提到外层，REST 与新工具共用单一判据；README / `DETAIL.zh.md` / `DETAIL.md` 更新使用方法；`test/panel-ux.mjs` 重写为「面板只留设置 + @回执时间 + 胶囊浮层 + 房间/文件工具」可证伪断言，新增 `test/conversation-tools.mjs`（真正调用工具 execute：房间 send/list、文件 list/remove、路径白名单拒绝不回显、参数校验），更新 `test/settings-ui.mjs`/`entry-slot.mjs`/`bugfix-regressions.mjs`/`config-settings.mjs` 的旧 tab 断言。全量 40 套 e2e 退出码 0。
- **设置页按优秀案例重设 + 修两个隐藏字段 bug**（2026-12-22 用户「网上找找设置页的优秀案例，重新调整下设置页面」）：参考 Android 官方设置指南（分组容器、辅助文本反映当前状态、窄屏单列、避免宽表格）与墨刀设置页设计（分组/保存生效范围/失败状态），`client.js` 设置面板重设：①顶部概览卡（状态点 + 名称 + 在线节点数）；②联机规则折叠头从整段文字改为短标题，正文按「每台唯一/两端一致/本机设置」三类清单；③每个字段标签加同款**分类徽章**（唯一=蓝/一致=绿/本机=灰/凭据=橙），不看小字就知道改了影响谁；④保存栏独立成块、结果窄屏整行；⑤自动获取区改键值对齐行；⑥`@media (max-width:420px)` 下 Git 平台+令牌改单列，适配 ohos 346dp 窄屏。**顺带修两个真实 bug**：草稿未设置 `transportMode`/`rendezvousBackend` 时，下拉显示默认 iroh/git，但条件渲染用严格相等导致默认分支都不渲染（iroh 下载入口 / 会合配置字段全部消失）；改为下拉值与条件同源常量。双语 STRINGS 同步；`test/panel-ux.mjs` 加徽章/规则清单/概览卡/窄屏静态与渲染断言。全量 40 套 e2e + node --check + npm pack --dry-run 全绿。

- **源码审查隐患全修（2026-12-22 用户「全修」）**：本地深度审查 + win10 从 Windows 角度确认，修复 22 项。严重：①**S1** `/federation/file/send` 的 `path` 限制在工作区 cwd / 配置 cwd / 接收目录内，堵住读私钥等任意本地文件外传；②**S2** `isHighRisk` 兼容版本化能力位（`file-v1`→`file`），新增可选 `fileAuthRequired` 开关让 file-offer 走高危门禁（默认关保持兼容）；③**S3** 会合服务 rooms 加容量上限（512 房 / 256 peer）+ announce 前 pruneAll，堵住 OOM。
- **中等**：M1 iroh 二进制下载 sha 至少两源一致才接受；M2/W1 Windows rename 前先 unlink 旧目标；M4 配 sharedSecret 时严格模式拒绝明文帧；M5 模型回退 `select()` 改 await（防动作在切模型完成前投出）；M6 工具探测加 60s TTL 缓存（防热路径 spawnSync 阻塞）；M7 恢复会话只取最后一条 assistant 正文（防历史污染回执）；M8 via 链改全链去重 + 64 跳硬上限拒绝，不再截断丢链首（防超长回环漏检）；M9 统一 `import { randomUUID } from 'node:crypto'`，去除全局 crypto 依赖。
- **轻微**：删 daemon 死代码、幂等 JSONL 原子写、rendezvous 入口判断改 `pathToFileURL`（W3）、abort 监听器移除、iroh primer socket 泄漏、manifest 串行写锁、下载临时名加随机UUID、`/federation/model` 字符白名单、allowedPeers 数组兜底；M3/W2 `safeFileName` 拒绝 Windows 保留设备名（含带扩展名）。
- **验证**：新增 `test/audit-fixes.mjs`（9 类修复可证伪），更新 `test/loop-guard.mjs` 兼容 randomUUID 写法。`npm run check` 全绿（node --check + 全量 38 套 e2e + npm pack --dry-run）。issue 本地留档 `调查报告/issue-本地留档-源码审查全修-20261222.md`。**未发版**。

## 0.0.19 (2026-12-22)

- **彻底堵住派活绕过路径（用户 2026-12-21 引用「已知未覆盖」说「继续」）**：0.0.18 的 `fed-` 守卫只管本机 agent 的 `federation_dispatch` 工具，REST `/federation/invoke`、CLI 以及被派活方派生的子 agent 仍能转派，A→B→C→A 多节点回环在 daemon 层无人能拦。两层加固：①**跨节点 via 链**：`invoke` 帧加 `via?: string[]`（wire 只增不撤），派活 daemon 把本机 peerId 记为链首，入站发现链含本机 `identity.id` 立即回 `invoke-done` 固定码 `loop-detected` + 落审计 `invoke-loop-detected`，不建 agent 不执行；否则追加本机 id（上限 16 跳）经 executor 挂到 `agent.federationVia` 供工具续传。②**子 agent 谱系守卫**：内核 `childSessionMeta()` 只挑五字段白名单、不继承插件自定义 meta，改订阅内核 `subagent/start` 事件（`id`→`parentSessionId`）维护有界谱系图，工具守卫调纯函数 `isFederationDescendant(sessionId, header, parents)`（`host/loop-guard.js`）上溯至多 16 跳，命中 `fed-` 即拒；事件未到时用 `header.origin === 'subagent' && /^fed-/i.test(header.parentSession)` 兜底，sid 缺失 fail-closed。判定抽成纯函数便于单测多代链。
- **同步**：`host/transport.js` FedEnvelope typedef 补 `via`、`docs/DETAIL.md`/`DETAIL.zh.md` 补两条坑位与 wire 说明、`docs/TECHNICAL.md`/`TECHNICAL.en.md` 验证状态、AGENTS.md 坑位索引。新增 `host/loop-guard.js`、`test/loop-chain.mjs`，增强 `test/loop-guard.mjs`（第三代子 agent / header 兜底 / fail-closed）。全量 37 套 e2e 退出码 0。

## 0.0.18 (2026-12-21)

- **死循环隐患排查与修复（用户要求「继续验证、发现 bug 并修复，尤其各种爱死循环的重点关注」）**：两名审查代理只读审查 + 逐条核实代码，修复 4 条死循环路径与 6 条健壮性问题。①**显式 sessionId 绕过 fed- 守卫**：`host/executor.js` 对派活会话强制 `fed-` 前缀（外部显式 sid 也加），工具守卫改大小写不敏感 + `exec.agent` 缺失 fail-closed，堵住 A→B→A 回环；②**inflight 重试饥饿环**：`host/daemon.js` 幂等 `begin(key)` 失败不再静默丢弃，改为挂起等首次结算后重放（带上限防悬挂），切断「重试→丢弃→超时→重试」；③**degradedSelect 使 goal guard 失效**：切模型失败前置 null 前先 disarm 旧 agent 的 armed goal，掐断 goal-round-driver 反复续跑；④**子 agent 派生绕过**：FED_GUARD 明禁派生子 agent（提示词层软约束，内核侧硬继承需另行配合）。
- **健壮性**：`federation_dispatch` schema 加 `idempotencyKey`（重试不再重复执行）；幂等结算记录保存并回放绝对时间（失败重放不再只剩 code）；`host/local-transport.js` 重连改指数退避 250ms→30s（原固定 1s 风暴）；修 `host/daemon.js` 的 `this.options.logger` 二次抛错（constructor 从未赋值 `this.options`）；修 `test/reliability.mjs` 假绿断言（`seenInbound` 恒为 0 → 改读 `idem.stats().size`）。
- **回归**：新增 `test/retry-inflight.mjs`（inflight 重试拿回执、只执行一次）、`test/goal-guard-degraded.mjs`（degradedSelect 时 disarm）、增强 `test/loop-guard.mjs`（显式 sid 强制前缀 + 大小写 + 幂等键）、`test/idempotency.mjs`（时间字段回放）、更新 `test/context.mjs`/`test/model-fallback.mjs` 的 fed- 前缀断言。全量 37 套 e2e 退出码 0。issue 本地留档：`调查报告/issue-本地留档-死循环隐患综合排查-20261221.md`。

## 0.0.17 (2026-12-21)

- **会话进度主动查询（invoke-status pull 帧，2026-12-21 用户定）**：此前 federation 是单向 push——对端只回 `invoke-event`(chunk) 和 `invoke-done`，没有"你问我答"，对端 agent 卡死/不回话时派活方只能看 `pending` 挂着，看不到内部进度。新增 `invoke-status` / `invoke-status-resp` 帧：派活方 daemon 主动问、对端 daemon **直接从自己的在途表答**（绕开 agent 会话，卡死也能答）。daemon 加 `taskProgress` 旁路表（inbound/outbound/queued 三态 + 最近 chunk 预览，完成/取消/关闭即清理）、`statusSnapshot()`、`queryStatus(target, callId, timeoutMs)`；快照带 ISO 绝对时间 `startedAt` + `elapsedMs`，不回显宿主路径。能力位加 `status-v1`（只增不撤）。入口：`federation_status` 工具（schema+render，agent 可主动查）、REST `/federation/status`（GET 本机快照 / POST 查对端）、CLI `progress [TARGET [CALLID]]`、systemPrompt 补一句。兼容：旧版对端不认该帧 → 超时降级固定码 `timeout`，peer 离线 → `peer-not-found`。回归 `test/status.mjs`（含 agent 卡死 daemon 仍答、callId 过滤、绝对时间、降级、旁路表清理）+ 更新 `test/capabilities.mjs`。同步 `docs/DETAIL.md`/`DETAIL.zh.md`、`docs/TECHNICAL.md`/`TECHNICAL.en.md`、`host/transport.js` FedEnvelope typedef、`host/types.js` FedTaskStatus、AGENTS.md 坑位索引。
- **模型回退改为「同会话切模型」，不再新开会话**（2026-12-21 用户定）：此前 `modelChain` 回退每个候选都 `agentLoop.create(sessionId=fed-UUID)`，模型执行力不行时切下一个等于新开派活会话。改为整个回退循环固定一个 sessionId；agent 已建成就用内核正统 `agent.model.select({provider,model,reasoningEffort})` 在当前会话切模型 + `followup` 重投同一任务，不重新 create（内核自动插入 `[model changed: …]` 提示、会话历史连续）；create 失败（无 agent 可复用）才用同一 sessionId 重建。老内核无 `select` 时降级重建并标 `degradedSelect`。goal guard 提到 run 层只装一次（闭包读 state.agent，重建后自动指向新 agent）。回执增 `sameSession: true`、`modelSwitches:[…]`。回退语义不变（仅模型级失败回退、timeout/cancelled/续接/单次覆盖不回退、失败不 emit、固定码不回显路径）。回归 `test/model-fallback.mjs` 强制断言 `create` 只 1 次、`select` 记录、全程 sessionId 一致；issue 本地留档 `调查报告/issue-本地留档-派活回退同会话切模型-20261221.md`。全量 34 套 e2e 全绿 + `npm run check` 通过。

## 0.0.16 (2026-12-21)

- **修复「派活出去被反复执行/重建会话/拆任务再派回」死循环（goal 自动续跑，2026-12-21 用户报）**：0.0.15 已用 `fed-` 会话前缀在 `federation_dispatch` 工具层硬拦二次转派，但对端 agent 若擅自 `create_goal`（内核默认会 arm），`dsh-goal-round-driver` 会在本轮 idle 后自动续跑下一轮，形成死循环。0.0.16 两层拦截：①FED_GUARD 正文明禁 `create_goal`/`update_goal(resume)`/定时续跑 + 再派活；②执行层订阅 `goal/changed`，对派活会话被 arm 的 goal 立即 `disarm`（`ctx.get('goals')` 安全取服务、事件 live agent + id 比较、本轮末兜底 disarm），goal 服务缺席时降级为仅提示词约束。回归 `test/receipt-time.mjs`。
- **回执带绝对时间，不再只给「多少秒结束」**（2026-12-21 用户定）：executor 成功/失败结果都带 `startedAt`/`endedAt`（ISO 8601）+ `startedAtText`/`endedAtText`（本地可读 `YYYY-MM-DD HH:mm:ss`）+ `durationMs`；经 `invoke-done` 帧透传（成功在 `result`、失败在帧顶层），`federation_dispatch` 工具 output schema 增字段、render 文本写「[派活回执] 开始于 … 完成于 …」，`/federation/invoke` 与 REST 同步带。跨主机 e2e 日志确认真实回流绝对时间。回归 `test/receipt-time.mjs`。
- 同步 `docs/DETAIL.md`/`DETAIL.zh.md` 坑位、`docs/TECHNICAL.md` 验证状态、`host/transport.js` FedEnvelope typedef、AGENTS.md 坑位索引。全量 31 套 e2e 退出码 0。

## 0.0.15 (2026-12-21)

- **防派活死循环**（2026-12-21 事故）：派活给对端做调研，对端 agent 把任务拆解又派回本机/第三方，三节点来回踢皮球形成死循环（21:05-21:12 每分钟 2-4 条派活）。修复：①executor 新建派活会话用 `fed-` 前缀标记，任务正文注入 `FED_GUARD` 约束禁止再派活；②`federation_dispatch` 工具对 `fed-` 会话硬拦截，返回固定码 `dispatch-loop-guard`；③显式 sessionId 续接原样保留不破坏语义。回归 `test/loop-guard.mjs`。本机已热同步验证：派活正常回传、无连锁。

## 0.0.14 (2026-12-21)

- **修复联邦派活"执行了但派活方收到 runtime-error"**（2026-12-21）：`extractAssistantText` 读的是 `rec.data.type`，但真实内核 `SessionEvent` 的 type 在**事件顶层** `rec.type`、正文在 `rec.data.message`——导致永远提取不到 assistant 正文、返回 `runtime-error`。之前 stub 自测把 type 造假在 `rec.data.type` 才一直绿灯，真实 agent 一跑就暴露（对端 win10 派活、本机 agent 明明回复了 PONG，invoke 历史却记 failed/runtime-error）。改为兼容两种结构（优先 `rec.type`），并把 `test/context.mjs` 的 stub 换成真实内核事件结构防回归。**这是"派活没收到结果"的真正根因**。落盘诊断证据见 `调查报告/调查报告-派活无结果诊断-20261221.md`。
- **设置面板：新增工作目录设置项 + 分组折叠优化**（2026-12-21）：①新增「工作目录」字段（`config.cwd`，绝对路径校验），派活会话落该目录、与 DSH 常用目录一致，便于查找；留空跟随宿主默认。②设置面板从 19 项平铺改为「基本 / 网络与节点 / 会合发现 / 模型与高级 / 自动获取」五组 `<details>` 折叠，默认只展开基本组，保存按钮置顶，页面大幅缩短。③配置回显 `auto.cwdSource` 展示当前会话将落在哪个目录。回归 `test/settings-ui.mjs`（真正渲染设置面板）。
- **联邦日志落盘**：本机配置 `invokeStoreDir: var/federation-invoke`、`auditLogDir: var/federation-audit`，派活成败与错误码可回查（此前空配置不落盘，排查无据）。

## 0.0.13 (2026-12-21)

- **修复 0.0.12 激活失败回滚到 0.0.11**（2026-12-21）：0.0.12 的 cwd 修复用了 `ctx.workingDirectory?.defaultDirectory`，但 `workingDirectory` 不是插件 `inject` 声明的 baseline 服务，cordis 对未注入属性访问**直接抛错**（可选链挡不住），导致 `federation-panel (dsh-federation): Error: cannot get property "workingDirectory" without inject`，插件 fiber 激活失败被回滚。改为 `ctx.get('workingDirectory')` 安全取服务（缺席返回 undefined），并用带 cordis Proxy 语义（未注入属性访问抛错）的 mock 加回归断言 `test/cwd-meta.mjs`，杜绝再犯。这是 0.0.9「非 baseline 服务别进静态 inject」坑的同源变体（这次是直接属性访问而非 inject 声明）。

## 0.0.12 (2026-12-21)

- **修复派活会话落 `_no-cwd` 分区导致 UI 报 `session/not-found`**（2026-12-21）：executor 原先在 cwd 为空时给内核 `agentLoop.create` 传 `meta={}`（`meta.cwd === undefined`），内核据此把会话落到 `_no-cwd` 分区；DSH 重启后 UI 按当前工作目录分区加载该会话找不到，表现为「联邦内容发过来了却看不到/不执行」。改为 `meta.cwd` 永远传明确字符串：显式 config.cwd > 宿主 `workingDirectory.defaultDirectory` > `process.cwd()` 兜底，三者都取不到也传空串而非 `undefined`。派活任务本身一直正常执行，本修复只让会话历史可被 UI 定位。回归 `test/cwd-meta.mjs`。调查详见仓库 `调查报告/调查报告-联邦会话加载失败与不执行-20261221.md`。
- **全量借鉴 ds-harness-remote 可靠性与 dsh-remote-bridge 治理纪律**（2026-12-21）：①**幂等键** `idempotencyKey`（invoke 帧字段）+ `IdempotencyStore`，成功/失败都结算落表、可 JSONL 持久化、重启可重放——超时重发不再重复执行失败任务；②**版本化能力位** `agent-v1`/`file-v1` 等只增不撤，hello 上报 + 派活前协商，裸名向后兼容；③**运行时权限模式** default/auto/full-access/bypass + 高危门禁，default 待审批用 `approvalTimeoutMs` 超时默认拒绝（无人值守不挂起）；④**可证伪安全断言** 9 条逐条认领；⑤**回落可解释** `transportFallback={from,to,reason}` 固定码（离线回退到队列）；⑥真实 TCP 集成验证能力位协商/幂等重放/高危审批全链路。新增 `host/idempotency.js` / `host/capabilities.js` / `host/permission.js` 与 6 套测试。全部向后兼容：不配置时幂等退化旧去重、能力位兼容裸名、权限默认只影响高危能力。
- **治理纪律**：`package.json` 加 `check` script（node --check → npm test → npm pack --dry-run 三道门一条命令）；AGENTS.md 新增 §2.5 issue 先行、§5 对外表述三态对齐；`test/package-consistency.mjs` 加 TECHNICAL 双语口径一致性机检。门禁：`npm run check` 全绿、30 套 e2e 全绿退出码 0。调查详见仓库 `调查报告/调查报告-从ds-harness-remote借鉴-20261221.md`。

## 0.0.11 (2026-12-21)

- **默认模型多选 + 模型故障自动回退**（2026-12-21）：设置面板新增「默认模型（按优先级回退）」多选项目——从内核 `modelController.catalog()` 按 provider 分组拉当前可用模型，用户勾选并排序（第 1 个主模型，后面依次回退）。新增有序配置 `modelChain`（`[{provider,model,reasoningEffort?}]`，0–8 项，空数组=单模型/宿主默认），新增 REST `/federation/models`（可选服务缺席时降级，不进静态 inject）。executor 按链尝试，仅在模型级失败（create 抛错 / whenIdle `runtime-error` / 空正文）时切下一个；`timeout`/`cancelled`/显式 `sessionId` 续接/单次显式 params 覆盖不回退；失败尝试不 emit、无重复正文，结果带 `fallbackUsed`。向后兼容：未配 `modelChain` 维持原单模型行为。回归 `test/model-fallback.mjs`。调查详见仓库 `调查报告/调查报告-默认模型多选与回退-20261221.md`。

## 0.0.10 (2026-12-21)

- **修复 0.0.9 在 DSH 0.3.0-rc.3 上激活失败回滚到 0.0.7**（2026-12-21）：0.0.9 的 client 把非 baseline 服务 `inputTriggers` 写进静态 `inject`，该服务由 `dsh-client-ui-input-trigger` 插件动态注册、fiber 激活时尚未就绪，导致整包 activate 失败被回滚。改为 `inject: ['slots']` 只保留 baseline 硬依赖，在 `apply` 内用 `ctx.inject(['inputTriggers'], …)` 动态等待——服务缺席只降级 `@` 派活，不阻塞插件激活。Host 侧 `systemPrompt`/`tools` 同样由可选链 `ctx.systemPrompt?.section` 改为 `ctx.inject(['systemPrompt','tools'], …)` 动态等待，修复「功能加载成功却不生效」。`engines.dsh` 不变（版本检查本就通过，问题在激活阶段）。回归 `test/member-environment.mjs` + `test/entry-slot.mjs` 断言静态 inject 不再含 inputTriggers、改用 ctx.inject。

## 0.0.9 (2026-12-21)

- **成员引进 prompt + `@` 派活**（2026-12-21）：联邦成员握手时上报简单环境画像（os/arch/language/runtime + 可用工具能力如 `adb`/`hdc`，只记工具名不记路径，隐私不采集 IP/令牌/路径）。Host 侧 `systemPrompt.section` 把在线成员清单（含环境）注入每次模型请求，让 agent 知道有哪些成员可调动；注册 `federation_dispatch` 工具，agent 据此把任务派给指定成员。Client 侧注册 `@` source（`trigger:'@'`，组名 `federation`）：`candidates` 列成员（含环境描述）、`codec.serialize` 把成员序列化成结构化文本引进 prompt、`matchEnter` 拦截「@成员 任务」整行直接调 `/federation/invoke` 派活（不走本地 agent，机制同 `/goal`）。`test/member-environment.mjs` 覆盖环境采集/隐私边界/hello 上报/工具与 source 注册。
- 状态胶囊改为两处显示且输入框内更精简：输入框工具行 `conversation.input.left`（模型选择器之前）放精简版（状态点 + 纯节点数）；输入框下方状态条 `conversation.composer.dock` 放原版（状态点 + 「联邦网络 · N 节点」）。两处共用同一份 `/federation/peers` 数据（5s 刷新）；完整面板入口仍在 root scope 的 `plugins.tab`，不受影响。回归 `test/entry-slot.mjs` 覆盖三槽位注入与呈现区分。

## 0.0.8 (2026-12-21)

Patch release：iroh + 会合发现自动走 mesh 全互联，每台主机同时 serve + 拨号其他所有节点，任意两节点两两双向互连。

- iroh 模式改为全互联：配了会合发现（git 令牌或 http 三项）时，iroh 自动走 mesh —— 每台主机同时 serve + 拨号其他所有节点，任意两节点两两双向互连（A↔B / A↔C / B↔C），不再需要区分 serve/dial 或手填 ticket；静态 ticket 无会合发现时保留原单连语义。新增 `test/iroh-fullmesh.mjs`，真实三节点 mesh 两两派活回归通过。

## 0.0.7 (2026-12-20)

Patch release：设置面板默认值收敛、节点策略补全、联机规则写给人看。

- 修复 issue IL4IK4：`listenPort` 留空或 0 自动取默认 43010（原 `ready=!!listenPort` 让 daemon 不启动、health 等路由一起 404）；`allowedPeers` 空数组由「拒绝所有」改为放行所有 peer，新增 `blockedPeers` 黑名单（优先拒绝），本地 TCP 与 mesh 两处传输层同步执法。
- 默认值收敛：传输模式默认 iroh、会合方式默认 git、显示名称默认取 peerId（面板去掉手填名字框），端口/传输/会合/白名单都有默认或留空语义。
- iroh 自动下载：选 iroh/mesh 保存时若本机未装 iroh-serve 即自动三源竞速下载，不用单独点按钮；手动按钮保留。
- 联机规则可读化：面板顶部写清「每台唯一 / 两端一致 / 本机设置 / 本机凭据」，每个字段说明前带同样标记，避免两台主机靠猜配置。中英双语同步。
- 新增 `test/peer-policy.mjs`；全量 20 套 e2e 全绿、退出码 0。

## 0.0.6 (2026-12-20)

Patch release：修复面板按钮浅色主题不可见，新增 iroh 二进制按系统一键下载。

- 修复联邦面板所有按钮（派活/发送/取消/发送文件/保存）在浅色主题下不可见：`.dsh-fed-btn` 用了 DSH 主题里不存在的 `--dsw-alias-accent-primary`（透明底，无 fallback）+ `--dsw-alias-on-accent-primary`（白字），白字透明底导致隐形。改用 DSH 官方按钮配对 `button-primary-fill` + `label-primary-foreground`（均带 fallback），并把不存在的 `--dsw-alias-bg-layer-0` / `--dsw-alias-accent-primary` 全部替换为存在变量。`test/bugfix-regressions.mjs` 加主题变量白名单断言，全量 18 套 e2e 全绿。
- 新增 iroh 二进制按系统下载：传输模式选 iroh/mesh 后，设置区出现平台下拉（自动识别当前系统，5 种平台）与下载按钮。服务端从 AtomGit / Gitee / GitHub 三源同时竞速下载（实测 0.43s / 3.78s / GitHub 60s 超时），三源 sha256 交叉验证一致才落盘到 `var/iroh/`（禁 /tmp），单源 20s 超时、64MB 上限，失败只回固定码。下载后 `resolveIrohBinary` 自动探测启用，无需手填路径。新增 `host/iroh-download.js`、`test/iroh-download.mjs`、`POST /federation/iroh/download`；全量 19 套 e2e 全绿，真实网络实测 AtomGit 胜出（5.7MB，2s，sha256 与官方一致）。

## 0.0.5 (2026-12-20)

Patch release：设置面板加回 Git 令牌手填框、保存按钮移到顶部。

- 修复 issue IL4HCQ：设置面板加回 Git 令牌手填框（`gitToken` 纳入可编辑白名单 + 密钥集合，与 Git 平台下拉并排、前下拉后粘贴，留空维持原值），令牌来源仍在自动项只读展示。保存按钮移到设置区顶部并去掉 `!writable` 灰化——无配置编辑器时点击给明确提示而非静默禁用，解决移动端「拉到底也看不到保存按钮」。

## 0.0.4 (2026-12-20)

Patch release：设置面板简化、恢复状态胶囊、`engines.dsh` 兼容 0.3.0 全系列。

- 修复 issue IL4H07：去掉手填「Git 所有者」字段，owner 由 `GitRendezvousClient` 从令牌调平台 `/user` 端点反查（param 平台 query、header 平台 Bearer）；失败只记状态、不回显令牌。Git 仓库名固定 `federation-RENDEZVOUS`，面板只读展示、不可修改。各可设置项增加用途说明小字与默认值 placeholder（中英双语）。
- 恢复状态胶囊：在 root scope 的 `shell.overlay` 注册一个只显示状态点 + 节点数的胶囊（任何会话都不丢 entry），保留 `plugins.tab` 完整面板作为入口；会话级 `conversation.composer.dock` 不再使用。
- `engines.dsh` 由 `^0.3.0-rc.3` 放宽为 `>=0.3.0-rc.1`（2026-12-29 去掉 `<0.4.0` 上界，兼容 0.3.x / 0.4.x；截图反馈 0.3.0-rc.2 安装被拒）。

## 0.0.3 (2026-12-20)

Patch release: 联邦面板入口改为插件页 root scope 独立 tab（修复新会话丢入口），并修复未配置时设置面板无法从零启用的死锁。

- 修复 issue IL4GSG：联邦面板入口从会话级 `conversation.composer.dock`（输入框下方胶囊 + popover）改为 root scope 的插件页独立 tab（`plugins.tab`），彻底解决「新开会话看不到联邦入口」——会话级槽位声明重建时 entry 会丢失，root scope tab 不受会话切换影响。胶囊外壳与 popover 移除，派活/房间/文件/设置四分区直接铺开；label 用 thunk 跟随 locale。新增 `test/entry-slot.mjs`（真加载 client 模块 + apply，断言注入目标/元数据/label thunk），全量 17 套 e2e 全绿。
- 修复 issue IL4GLZ：设置面板死锁——未配置 `peerId` 时 `apply` 早退导致 `/federation/config` 与 `/federation/config/save` 路由不注册，面板无表单、无法从零启用。将两个路由连同依赖的 `runtimeModel` / `allowedPeers` 上移为独立 effect，不再依赖 daemon 就绪；`test/config-settings.mjs` 增加「未配置时 config 路由仍返回 200 且保存路由明确拒绝」回归。

## 0.0.2 (2026-12-20)

Patch release: 面板设置 tab（自动获取式配置）、12 处代码审查修复、文档结构整理（README 精简 + 机器向文档移 docs/ + 调研报告入仓库子目录）。

- 修复 issue IL4GDC：联邦胶囊面板新增「设置」tab，只暴露必须手填的字段（peerId / 端口 / 绑定地址 / 传输模式 / 白名单 / 共享密钥 / 会合方式）；`hostId` / `gitToken` / `irohBinary` / `irohTicket` / 默认模型以只读方式展示来源，不进表单。密钥用密码框、只回「是否已设置」不回明文；保存经 `configEditor` 写回 profile patch 并触发重载。
- Host 新增 `GET /federation/config` 与 `POST /federation/config/save`（白名单字段校验 + 密钥不回显 + 无 editor 明确拒绝）。新增 `test/config-settings.mjs` 回归；全量 16 套 e2e 全绿。
- 修复 issue IL4G9X：`cordis.patch.yml` 的 `insert.name` 与 `client.js` 的 ModuleLoader id 由 `@local/dsh-federation` 改为 `dsh-federation`，与 npm 包名一致，解决启动 warning「1 entry did not activate」。
- 新增 `test/package-consistency.mjs` 回归：package.json / patch / client 三处名称一致性与 files 白名单。
- 修复代码审查发现的 12 处简单逻辑错误：畸形 hello 帧崩溃、三处未处理拒绝（daemon.start / onEnvelope / reply）、helloCache 无界增长、未 start 的 close 永久挂起、iroh restart 端口冲突、数字 hostId 导致 tickets 文件互相覆盖、executor 双重中止、房间消息跨房间串扰、面板流式取消失效与 tab 条件优先级错误。
- 新增 `test/bugfix-regressions.mjs` 回归覆盖上述关键修复。

## 0.0.1 (2026-12-20)

First published release. From `0.0.1` the plugin is versioned independently of the DSH kernel (`engines.dsh` is the kernel requirement, currently `^0.3.0-rc.3`).

- Self-contained federation daemon: `hello` handshake, `peerId` identity, `allowedPeers` whitelist, NDJSON over TCP, bounded inbound dedup, heartbeat and offline eviction.
- Real agent executor via `ctx.agentLoop`; failures return fixed codes and never echo host paths.
- Dispatch enhancements: cancel (`invoke-cancel` + `AbortSignal`), SSE streaming, batch dispatch, persisted history, health diagnostics.
- Reliability: end-to-end timeout, offline queue with auto-flush.
- Multi-host: iroh tunnel (cross-subnet NAT), rendezvous service, private Git repo rendezvous on Gitee/AtomGit/GitHub, full mesh with auto-takeover, room persistence, AES-256-GCM end-to-end encryption.
- Hardening: security audit log, capability-level ACL, config diagnostics, CLI (`cli.mjs`).
- Session context: `sessionId` resume, bounded `context` injection (20 messages / 2000 chars per item / 16000 chars total).
- Runtime default model: `GET/POST /federation/model`, one-shot `params.model/provider/reasoningEffort` overrides.
- Cross-host file transfer: `file-offer`/`file-chunk`/`file-done`/`file-cancel` frames, 24KB chunks, SHA-256 verification, 8MB cap, safe filename policy, REST upload/list/download/cancel/remove and panel "Files" tab.
- Web panel: React capsule + popover (peers, dispatch, rooms, files), same-origin REST.
- Documentation: `AGENTS.md` engineering constitution, `README.md` (Chinese) and `README_EN.md` (English), `docs/DETAIL.md` / `docs/DETAIL.zh.md`.
- Verification: 13 e2e suites pass with EXIT=0; `npm pack --dry-run` confirms `cli.mjs` and `host/*.js` are packaged.

Not verified in this release: panel rendering/clicks in a real browser (REST host auth uses a signed-cookie flow), and two physical hosts connected through public NAT.
