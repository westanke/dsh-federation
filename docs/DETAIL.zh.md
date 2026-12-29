![插件页的联邦网络 tab](preview.svg)

在 DSH 插件页（ Plugins ）注册一个独立的「联邦网络」tab（root scope，不随会话切换消失）：**面板只保留设置页**——派活 / 房间 / 文件都由会话页承担（人类都在会话里派活，不在面板操作）。面板顶部显示状态点 + 节点数量，下面直接铺开设置内容。

未配置联邦 daemon 时（缺少 peerId），面板显示「未启用」，不展示任何虚构节点。`listenPort` 留空或 0 会自动取默认 43010，不必手填。

配置方法见[技术参考](TECHNICAL.md)的「配置字段」一节：两端各设唯一 peerId，两端必须一致的项（共享密钥 / 传输模式 / 会合方式 / 房间码 / Git 平台与仓库）对齐，本机项（端口 / 名单）各自设置，一端填 dialHost/dialPort 主动拨号，并指定本机执行对端任务的 provider/model。面板顶部有整段「联机规则」人话说明，每个字段按【每台唯一】/【两端一致】/【本机设置】/【本机凭据】标注。关闭插件后该 tab 消失，其余页面不受影响。

> **为什么入口是插件页 tab、状态胶囊分两处显示**：早期版本把入口注入会话级 `conversation.composer.dock` 槽位；新开会话时该槽位的声明重建，插件注册的 entry 会丢失，导致「新会话看不到联邦入口」。现在设置面板放 root scope 的 `plugins.tab`（插件页独立 tab），不受会话切换影响。状态胶囊按用户要求分两处显示：输入框工具行 `conversation.input.left`（模型选择器之前）放**可点击**精简胶囊（状态点 + 纯节点数）——点开浮层列出在线节点、选节点填任务即可快速派活，回执带「开始于/完成于」绝对时间；输入框下方状态条 `conversation.composer.dock` 放原版（状态点 + 「联邦网络 · N 节点」，纯展示）。两处共用同一份在线数据，新会话重建最多丢这个快捷入口；`@派活` source 与 `federation_dispatch/room/file` 工具都在 root scope，退不丢。胶囊自身注入 CSS，不依赖设置页；浮层是视口居中的模态弹窗（遮罩 + 卡片 + 关闭按钮 + ESC / 点遮罩关闭），分区呈现节点、派活、回执与任务板。详见 `调查报告/` 下相关记录。

`transportMode: iroh`（默认）且配了会合发现时，自动走全互联：每台主机同时起一个 serve（在 `/federation/iroh-ticket` 公布 ticket）并从会合服务发现**其他所有**节点，为每个节点建一条 dial。任意两节点两两双向互连（A↔B、A↔C、B↔C），`irohRole` 与 `irohTicket` 都不用填——每台主机既是 server 也是 client。面板状态点反映 peer 在线情况，链路类型可在面板读取。只有没配会合发现时，`irohRole: serve/dial` + `irohTicket` 才保留原来的静态单连语义。

两台主机都在 NAT 后、彼此不可达时，配一套会合服务即可：两端填相同的会合方式/房间码/密钥（Git 私仓或 HTTP 常驻服务），每台主机自动登记自己的 ticket、自动发现并拨号其他所有主机，无需手工复制 ticket。

面板现在**只保留设置页**：只列必要字段并带默认值，能自动获取的只读展示；选 iroh/mesh 且本机未装 iroh-serve 时保存即自动下载。派活/房间/文件已移到会话页：会话里 `@成员 任务` 或可点击胶囊直接派活，`federation_dispatch` 工具交给 agent 派活，`federation_room`（send/list）广播/查看房间消息，`federation_file`（send/list/remove）跨主机收发文件（发送路径限工作区/cwd 白名单）。派活带端到端超时（默认 90s，可用 `timeoutMs` 调整），对端卡住或崩溃会收敛为失败，不会永远停在「执行中…」；回执带「开始于/完成于」绝对时间，不只给耗时秒数。

在 DSH 会话里可以直接调动联邦成员：每个成员连接握手（hello 帧）时上报一份**简单环境画像**——系统、架构、语言、运行时，以及本机可用的工具名（如 `adb`、`hdc`）；画像只记工具名，不采集 IP、路径、主机名或令牌。Host 把在线成员清单（含画像）注入每次模型请求的 system prompt（`systemPrompt.section`），并注册 `federation_dispatch` 工具，让 agent 知道有哪些成员可调动、能把任务派给谁。会话输入框敲 `@` 触发联邦成员候选（带环境描述），选中后成员信息以结构化文本引进 prompt；整行输入「@成员 任务」回车则直接派活给对端（复用 `/federation/invoke`，不走本地 agent，机制与 `/goal` 命令一致）。回归见 `test/member-environment.mjs`。

### 会话级槽位新会话丢 entry

界面入口不要注入 `conversation.composer.dock` 这类 session scope 槽位：新开会话时该槽位的声明重建，之前注册的 entry 会丢失，表现为「新会话看不到联邦入口」。改用 root scope 的 `plugins.tab`（插件页独立 tab）承载完整面板。状态胶囊是纯展示（非入口），可以放 session scope 槽位——现分两处：`conversation.input.left`（输入框内精简版）+ `conversation.composer.dock`（下方状态条原版），新会话重建最多丢数字、不影响派活。回归见 `test/entry-slot.mjs`——它真正加载 client 模块并调用 `apply`，断言注入三处槽位、注册 id 与 label thunk。

### 非 baseline 服务别进静态 inject

插件声明的静态 `inject` 是硬依赖：fiber 激活时会等待这些服务就绪，服务缺席或尚未注册就整包 activate 失败、被插件管理器回滚。0.0.9 把 `inputTriggers` 写进 client 的静态 `inject`，但它是 `dsh-client-ui-input-trigger` 插件动态注册的服务、不是内核 baseline，在 DSH 0.3.0-rc.3 上激活时未就绪，于是装上 0.0.9 又退回 0.0.7。正确做法：`inject` 只放内核 baseline（如 `slots`），非 baseline 服务在 `apply` 内用 `ctx.inject(['inputTriggers'], …)` 动态等待，服务缺席只降级 `@` 派活、不阻塞插件激活。Host 侧 `systemPrompt`/`tools` 同理——没声明进 inject 时用可选链 `ctx.systemPrompt?.section` 会因服务未注入到 ctx 而静默跳过，功能加载成功却不生效，改用 `ctx.inject`。回归见 `test/member-environment.mjs`。

### 模型目录是可选服务 + 回退只认模型级失败

设置面板「默认模型」多选的数据源是内核可选服务 `modelController.catalog()`（按 provider 分组的当前可路由模型，`ModelCatalog.groups`），缺席退回 `llm.listProviders()` + `listModels()`，两者都没有就 `available=false` 让面板降级为手填 provider/model。**不进静态 inject**（见上一条坑位）：REST `/federation/models` 注册在 `federation.config` effect（daemon 早退之前），用 `ctx.get` 按需取，未配置 peerId 时也能浏览模型。

运行时回退只认「模型级失败」：`create` 抛错 / `whenIdle` 的 `runtime-error` / 空正文，才切 `modelChain` 下一个；`timeout`、`cancelled`、显式 `sessionId` 续接、单次显式 params 覆盖**不回退**——否则会重复烧 token、破坏会话语义或违背用户显式指定。失败尝试不 emit，避免重试留下重复正文；全部失败回最后一个固定码、不回显宿主路径。未配 `modelChain` 时保持旧的单模型行为。回归 `test/model-fallback.mjs`。

### 端口 0 与空白名单 = 节点全灭

`listenPort: 0` 会让 `ready = !!listenPort` 为 false，daemon 根本不启动，`/federation/health` 等路由一起 404——面板上看就是「0 个节点且没有报错」。同理 `allowedPeers: []` 是**显式空白名单 = 拒绝所有**，不是「还没设置」。现在端口留空或 0 自动取默认 43010，`allowedPeers` 空数组改为放行所有 peer，另加 `blockedPeers` 黑名单（优先拒绝）。回归见 `test/peer-policy.mjs`。

### 联机规则要写给人看

跨主机配置里「必须一致」和「必须不同」的字段混在一起，用户靠猜就会连不上。面板顶部直接写一段规则：每台唯一 = peerId；两端一致 = 共享密钥 / 传输模式 / 会合方式 / 房间码 / Git 平台与仓库；本机设置 = 端口 / 名单；本机凭据 = 各自的 Git 令牌。每个字段说明前也带同样标记，命名默认取 peerId 不再让用户填第二个名字。

### 成员简报只记名字不记路径

成员环境画像里的工具能力（`adb`/`hdc` 等）只上报**工具名**，绝不带可执行文件的绝对路径——路径会泄露宿主目录结构，且对端用不上。实现见 `host/environment.js` 的 `detectTools`（`which`/`where` 探测后只留 name）。画像同样不含 IP、主机名、令牌；开启主机名上报需显式 `includeHostname: true`。回归 `test/member-environment.mjs` 断言画像不含 `/` 分隔符与 `192.` 网段。

### Release 资产 302 不跟跳

Gitee release 的下载链接不是直链：请求 `releases/download/<tag>/<asset>` 会 302 到 `attach_files/<id>/download/<asset>`。裸 `curl` 默认不跟跳，拿到的是 HTML 跳转页而不是二进制（把 HTML 当 iroh 程序落盘会在启动时报格式错）。Node `fetch` 默认 `redirect:'follow'`，但显式写上更保险。

只挂一个源还不够：本机实测同一份 5.7MB 二进制，AtomGit 0.43s、Gitee 3.78s、GitHub 60s 超时（只到 2MB）。所以 `host/iroh-download.js` 对三个源同时发起下载，谁先完整拿到且 sha256 匹配谁胜出，其余立即 abort；sha256 也从三源分别取并交叉验证一致才放行，防单源投毒。单源 20s 超时、64MB 上限，失败只回固定码，不回显宿主路径。回归见 `test/iroh-download.mjs`。

### 派活会话 meta.cwd 不能空

`ctx.agentLoop.create(id, options, meta)` 的 `meta.cwd` 决定会话落盘分区：`meta.cwd === undefined` 时内核把会话落到 `_no-cwd` 分区。派活会话若落这里，DSH 重启后 UI 按当前工作目录分区加载该会话就找不到，报 `session/not-found`——表现成「联邦把内容发过来了却不执行/看不到」，其实任务早已在 `_no-cwd` 里跑完并回流了。

executor 必须传明确的 `meta.cwd` 字符串，取值优先级：面板配置的 `config.cwd` > 宿主 `workingDirectory.defaultDirectory` > `process.cwd()`；三者都取不到也要传空串（非 `undefined`），避免落 `_no-cwd`。回归见 `test/cwd-meta.mjs`。

### 幂等失败也要落表

入站 invoke 的 `idempotencyKey`（帧字段，调用方可在 `params.idempotencyKey` 给）去重必须**成功和失败都结算落表**。只落成功的去重表在超时重发时会重复执行失败任务——这是借鉴 ds-harness-remote 的核心：`IdempotencyStore` 的 inflight 只放内存（崩溃后不留僵尸、对端重发可重执行），只有 `settle` 落盘、失败也落。命中结算记录直接重放上次结果（含失败固定码），不再执行。回归见 `test/idempotency.mjs` + `test/integration-new.mjs`。

### 能力位只增不撤

hello 帧的 `capabilities` 用版本化 token `<capability>-vN`（`agent-v1` / `file-v1` / `room-v1` / `echo-v1`），只增不撤；派活前按能力位协商：对端未宣告的能力/版本直接回 `capability-forbidden`。裸名（`agent`）作为旧版标记向后兼容（allowLegacy），对端报版本化 token 时裸名派活仍放行。同一能力迁移不重命名能力位。回归见 `test/capabilities.mjs`。

### 高危审批不能永久挂起

联邦是机器对机器、无人值守，permissionMode=`default` 的高危能力（file/exec/shell/command）待审批**必须有超时默认拒绝**（`approvalTimeoutMs`，默认 30s），绝不无限等待（对比 Hive 的 ask-answer 是人盯着屏幕，联邦没有这个前提）。四档：default（待审批+超时拒绝）/ auto（自动放行）/ full-access / bypass；对 peer 显式授权 `peerPermissions[peer].highRiskGranted` 等同放行。低风险能力（agent/echo/room）不受门禁影响，老配置零行为变化。回归见 `test/permission.mjs` + `test/integration-new.mjs`。

### 集成测试拨号顺序

真实 TCP 集成测试里 `LocalTcpTransport` 用 `dialTo` 的一方是主动拨号方：**必须先启动被拨方（监听端），再启动拨号方**，反序会连不上而静默超时（测试挂到 e2e 超时）。见 `test/integration-new.mjs` 的 `await a.start(); await b.start()` 顺序。

### stub 事件结构别造假

executor 的 `extractAssistantText` 从 `agent.session.ownEvents()` 提取 assistant 正文。真实内核 `SessionEvent` 的 `type` 在**事件顶层**（`rec.type === 'assistant/message'`）、正文在 `rec.data.message.content`；曾在 `rec.data.type` 上判型，导致真实 agent 一跑就提取不到正文 → 派活回 `runtime-error`（对端执行成功、发起方却收到失败）。测试 stub 把 type 造假在 `rec.data.type` 才一直绿灯，漏判了两年。铁律：**mock 必须按消费侧的真实数据结构造，别按实现方便造**。0.0.14 改为兼容两种结构，并把 `test/context.mjs` 的 stub 换成真实内核结构。

### 被派活方不许自动续跑（goal-round-driver）

派活会话由 executor 用 `agentLoop.create` 建、sessionId 打 `fed-` 前缀。但对端 agent 若擅自 `create_goal`（内核默认会 arm），`dsh-goal-round-driver` 会在本轮 idle 后自动续跑下一轮——表现为「派出去一件、对端反复执行/重建会话/拆任务再派回」，形成死循环。0.0.15 已用 `fed-` 前缀在 `federation_dispatch` 工具层硬拦二次转派（`dispatch-loop-guard`），但拦不住 goal 自动续跑。0.0.16 两层拦截：①FED_GUARD 正文明禁 `create_goal`/`update_goal(resume)`/定时续跑；②执行层订阅 `goal/changed`，对派活会话被 arm 的 goal 立即 `disarm`（用事件里的 live agent + id 比较，`ctx.get('goals')` 安全取服务，缺席降级为仅提示词约束），并在本轮结束时兜底 disarm。回归 `test/receipt-time.mjs`。

### 回执要绝对时间，不只耗时秒数

派活结果此前只给 `durationMs`（耗时），用户要「什么时候开始、什么时候完成」的绝对时间点。0.0.16 起 executor 成功/失败结果都带 `startedAt`/`endedAt`（ISO 8601，如 `2026-12-21T13:40:03.066Z`）+ `startedAtText`/`endedAtText`（本地可读 `YYYY-MM-DD HH:mm:ss`）+ `durationMs`；经 `invoke-done` 帧（成功在 `result` 内、失败在帧顶层）透传，`federation_dispatch` 工具 output schema 增字段、render 文本写「[派活回执] 开始于 … 完成于 …」。上层 `/federation/invoke` 与 REST 同样带。回归 `test/receipt-time.mjs`。

### 会话进度只能等回执，卡住就两眼一抹黑

federation 原是单向 push：对端只回 `invoke-event`(chunk) 与 `invoke-done`，没有「你问我答」的查询帧。对端 agent 卡死/不回话时，派活方只能看 `pending` 挂着，看不到它内部跑到哪。0.0.17 新增 `invoke-status` / `invoke-status-resp` 帧（daemon 层 pull）：派活方 daemon 主动问，对端 daemon **直接从自己的在途表答**，完全不惊动 agent 会话——卡死也能答。daemon 加 `taskProgress` 旁路表（inbound/outbound/queued 三态 + 最近 chunk 预览，完成/取消/关闭即清理）、`statusSnapshot()`、`queryStatus(target, callId, timeoutMs)`；快照带 ISO 绝对时间 `startedAt` + `elapsedMs`，不回显宿主路径。能力位加 `status-v1`（只增不撤）。入口：`federation_status` 工具、REST `/federation/status`（GET 本机快照 / POST 查对端）、CLI `progress [TARGET [CALLID]]`。兼容：旧版对端不认该帧 → 超时降级固定码 `timeout`，peer 离线 → `peer-not-found`。回归 `test/status.mjs`。

### 模型回退要同会话切模型，别新开会话

`modelChain` 回退原实现每个候选都 `agentLoop.create(sessionId = fed-UUID)`——没有显式 sessionId 时每次回退都生成新 UUID，模型执行力不行时切下一个等于新开一个派活会话，用户在对端看不到同一会话的延续。内核其实有正统 API：`agent.model.select({provider,model,reasoningEffort})`（`@deepseek-ai/dsh-agent` 的 `AgentModel.select`，会话投影 `model/selection` 持久化，`installModelSelection` 自动插 `[model changed: …]` 提示；内核 `selectModel` 命令也走这条）。0.0.17 改为：整个回退循环固定一个 sessionId；agent 已建成就 `select` 切模型 + `followup` 重投同一任务，不重新 create；create 失败（无 agent 可复用）才用同一 sessionId 重建；老内核无 `select` 时降级重建并标 `degradedSelect`。goal guard 提到 run 层只装一次（闭包读 state.agent，重建后自动指向新 agent）。回执增 `sameSession: true`、`modelSwitches:[…]`。回退语义不变（仅模型级失败回退、timeout/cancelled/续接/单次覆盖不回退、失败不 emit、固定码不回显路径）。回归 `test/model-fallback.mjs` 强制断言 create 只 1 次、select 记录、全程 sessionId 一致。

### 显式 sessionId 能绕过 fed- 守卫形成回环

工具层唯一硬闸是 `exec.agent.id.startsWith('fed-')`（`index.js`），而 executor 原先把外部传入的合法 `sessionId` 原样使用、不加 `fed-` 前缀（`host/executor.js`）。REST `/federation/invoke` 的 `params.sessionId` 可任意指定，于是被派活方拿一个非 `fed-` 会话，工具守卫失效，可再派回原节点形成 A→B→A 死循环；大小写变体 `FED-x` 同样绕过。0.0.18 修复：executor 对派活会话**强制** `fed-` 前缀（外部显式 sid 也加，已是 fed- 前缀含大小写则不重复加），工具守卫改 `/^fed-/i.test(sessionId)` 且 `exec.agent` 缺失 fail-closed。FED_GUARD 同时明禁派生 subagent（软约束，内核侧硬继承需另行配合）。回归 `test/loop-guard.mjs`。

### inflight 重复静默丢弃 = 重试饥饿环

`host/daemon.js` 入站幂等：`check(key)` 对 inflight 返回 null，`begin(key)` 因记录已存在返回 false，原实现直接 `return` 且不发任何帧。派活方在长任务窗口（可达数分钟）拿不到回执，只能等自己 90s 超时再重试，形成「重试→丢弃→超时→重试」饥饿环。0.0.18 改为：inflight 重复挂起等待首次结算后重放（带 invokeTimeoutMs 上限防悬挂），结算落表即唤醒所有等待者；close 时也唤醒避免悬挂。幂等结算记录保存并回放绝对时间字段，失败重放不再只剩 code。回归 `test/retry-inflight.mjs` + `test/idempotency.mjs`。

### degradedSelect 回退让 goal guard 永久失效

模型回退里 `agent.model.select()` 失败（老内核无 select）时把 `state.agent` 置 null 重建，但 goal guard 的 `liveAgent.id !== state.agent.id` 判断因此恒真，旧 agent 的 armed goal 无人 disarm → goal-round-driver 反复续跑。0.0.18 在置 null 前先 `disarm` 旧 agent。回归 `test/goal-guard-degraded.mjs`。另修 `host/local-transport.js` 固定 1s 重连为指数退避 250ms→30s；`host/daemon.js` 的 `this.options.logger`（constructor 从未赋值 `this.options`）改为 `this.logger`；`test/reliability.mjs` 的 `seenInbound` 恒为 0 假绿改为读 `idem.stats().size`。

### 跨节点派活必须带 via 链，目标发现回环即拒

工具层 `fed-` 守卫只管住本机 agent 的 `federation_dispatch`，拦不住 REST `/federation/invoke`、CLI 或被派活方派生的子 agent 再转派；A→B→C→A 的多节点回环在 daemon 层无人能拦。0.0.19 给 `invoke` 帧加 `via?: string[]`（wire 字段，只增不撤，旧版不带 via 向后兼容）。派活方 daemon 默认把本机 `peerId` 记为链首；入站 `onInvoke` 若发现 `via` 含本机 `identity.id`，立即回 `invoke-done` 固定码 `loop-detected` 并落审计 `invoke-loop-detected`，**不创建 agent、不执行**；否则把本机 id 追加到链尾（上限 16 跳）传给 executor，executor 把链挂在 `state.agent.federationVia`，工具层再据它续传。注意 `onEnvelope` 的 invoke 路由也必须透传 `framed.via`，否则帧里的链到不了 `onInvoke`（曾在 `test/loop-chain.mjs` 上暴露为「含本机仍执行」）。回归 `test/loop-chain.mjs`。

### 子 agent 派生绕过 fed- 守卫

内核 `childSessionMeta()`（`dsh-subagent/src/child-agent.ts:127-144`）只挑 cwd/agentPreset/parentSession/origin/delegationDepth 五个白名单字段，插件写在派活会话上的自定义 meta 不会随子 agent 继承；因此被派活方只要用 `subagent` 派生一个子 agent，就能拿非 `fed-` 的 sessionId 再调 `federation_dispatch`，绕过工具守卫。0.0.19 改为：插件订阅内核 `subagent/start` 事件（`info.id` → `info.parentSessionId`）维护有界谱系图，工具守卫调用纯函数 `isFederationDescendant(sessionId, header, parents)`（`host/loop-guard.js`），沿谱系上溯至多 16 跳，任何一跳命中 `fed-` 即拒；事件边还没到时用 `header.origin === 'subagent' && /^fed-/i.test(header.parentSession)` 兜底；`sessionId` 缺失 fail-closed。判定抽成纯函数便于单测多代链。回归 `test/loop-guard.mjs`（新增第三代子 agent / header 兜底 / fail-closed 断言）。注意 `parentSession` 单独不足以分类（side/rewind 也有），以 `origin === 'subagent'` 为准。

### 派活约束与成员清单在 system prompt 里打架

`FED_GUARD` 自 0.0.15 起以文本前缀拼进派活会话首条 user message（`host/executor.js`），但同一会话的 system prompt 仍有 `federation-peers` section（`index.js`，成员清单 + "can be dispatched tasks via the federation_dispatch tool"），两套相反指令并存；任务正文与禁止约束又同属 user role，抗提示注入较弱。0.0.21 把 `FED_GUARD` 提到模块级导出，executor 与 `index.js` 共用一份文案：`federation-peers`（order 600）改为按会话条件返回空串，`federation-exec-guard`（order 590）按会话条件返回 `FED_GUARD`；判定复用工具层同一个 `isFederationDescendant(session?.id, session?.header, subagentParents)`，因此派活根会话、多代子 agent 与 header 兜底场景全部覆盖，`session` 缺席 fail-closed（不发清单、仍带约束）。executor 首条 user message 前缀保留作兜底（A+B 双保险），硬守卫（`fed-` / `dispatch-loop-guard` / `goal disarm` / `via` / 谱系）全部不变——prompt 只降低违规尝试，不替代执行层拦截。回归 `test/fed-guard-prompt.mjs`（真正调用 `apply()` 捕获两段 section 的 `text(context)` 逐场景断言）。

### 派活约束同类矛盾全修（0.0.21 追加）

排查报告《调查报告-派活约束同类矛盾排查-20261222.md》列出 7 处同类矛盾，本轮一并修掉，回归 `test/fed-contradictions.mjs`（42 套 e2e 全绿）：

1. **内核工具引导段对撞（A1）**：内核 `tool:goal`(2400) / `tool:schedule`(2500) / `tool:workflow`(2600) / `tool:ralph`(2700) / `tool:subagent`(2800) / `team:policy`(600) 均指导模型建目标、派生子 agent 或定时续跑，且排序在 `federation-exec-guard`(590) 之后。0.0.21 在 `host/executor.js` 对派活 agent 的 `agent.ctx`（内核「每 agent 作用域」，普通会话零影响）装作用域级硬守卫：`tools.restrict({deny: FED_DENIED_TOOLS})` 同时隐藏并禁止 `create_goal`/`update_goal`/`schedule_*`/`subagent`/`subagent_fork`/`workflow`/`ralph`/`team_task_create`/`federation_dispatch`；同名 `systemPrompt.section({name, order:0, text:()=>''})` 覆盖上述引导段（内核「最近作用域胜出」）。`goal/changed` disarm 保留兜底。
2. **工具描述指向空段（A2）**：`federation_dispatch` / `federation_status` 描述与参数说明不再引用派活会话已隐藏的 "Federated peers" section，改为中性的「在线 peer 的精确 id」；`FED_GUARD` 点名 `@成员 快捷派活` 也在禁止之列。
3. **`@成员` 触发器绕过（A3）**：`client.js` 的 `serializeRef` 不再注入「Dispatch tasks with...」指令；`matchEnter` 按内核 `project()` 传入的 `session.sessionId`（兼容 `id`）识别 `fed-` 前缀并拒绝拦截，请求体带 `sessionId`；`index.js` REST `/federation/invoke` 对 `fed-` 前缀 `sessionId` fail-closed 回 `dispatch-loop-guard`，并透传 `body.via` 供跨节点环检测。
4. **失败回执绝对时间（B1）**：`federation_dispatch.output.render` 失败分支补拼 `[派活回执] 开始于 … · 完成于 …`，与 `executor.js` / `invoke()` / `client.js receiptLine` 口径一致。
5. **包内配置模板默认（B2）**：`cordis.patch.yml` 默认改为 `transportMode: 'iroh'` + `rendezvousBackend: 'git'`，与 `index.js` 代码默认及面板联机规则一致（活跃 profile 已是该值，不受影响）。
6. **配置/文案残留（B3）**：移除 `EDITABLE_CONFIG.name` 与 `/federation/config` 的 `editable.name`、`client.js` 死文案与联机规则中不存在的「房间码」，`cordis.patch.yml` 去掉 `name` 行；`config.name` 仅保留旧配置兼容读取，显示名默认取 `peerId`。
7. **`file` 高危边界口径（C1）**：`host/permission.js` 与 `index.js` 明确 `decide()` 只裁决**入站能力帧**（`invoke` capability，及 `fileAuthRequired=true` 时的入站 `file-offer`）；本机用户主动经 `federation_file` 工具发起的**出站发送**由路径白名单 / 体积上限 / sha256 约束，不走 `decide()`。测试版 `fileAuthRequired` 默认 `true`（显式 `false` 才关闭）；边界已写进代码注释、工具描述与本节。

### 房间消息 list 只读磁盘导致「发了看不到」

`pushRoom`（`index.js`）把每条房间消息写进内存环形缓冲 `roomMessages`（上限 200），并仅在 `roomStoreDir` 非空时额外落盘。但 `federation_room` 工具的 `list` 分支原实现只用 `roomStore.read(roomId, limit)`，磁盘关闭时返回空数组；REST `/federation/room/messages?replay=false` 则读内存——同一功能两条读路径口径不一致。0.0.22 修：工具 `list` 改走统一 `readRoomMessages()`，合并内存与磁盘、按 `(roomId, peerId, sequence, time)` 去重并按时间排序取最新 limit 条；`/federation/room/rooms` 也把内存房间并入。双 daemon loopback 实测入站 `room` 帧确实到达 `subscribeRoom`，因此此前「对端 list 查不到」是读路径 bug，不是广播未送达。回归 `test/room-list.mjs`。

### 后台派活与结果回收（成员异步协作）

`federation_dispatch` 原实现 `await invoke()` 直到对端 `invoke-done`，本地 agent 在工具调用期间被阻塞；`daemon.taskProgress` 完成后即删，`invokeStore` 默认不落盘，因此没有「事后取回结果」的工具。0.0.22 新增 `wait?: boolean`（默认 true 保持同步语义）：`wait:false` 时本机先生成 callId 并立即返回 `{ok:true, status:'pending', callId}`，`invoke()` Promise 在后台继续结算；结算结果（ok / code / text / startedAt / endedAt / durationMs）写入有界内存表 `asyncResults`（200 条 FIFO），新增 `federation_result` 工具按 callId 或最近列表取回。`federation_result` 与 `federation_dispatch` 一并加入派活会话 `FED_DENIED_TOOLS`，避免被派活方再发起协作。内存结果表不落盘、不回显路径；需要持久化仍由 `invokeStoreDir` 的历史记录承担。回归 `test/background-dispatch.mjs`。

### 团队成员管理与任务板（0.0.23）

把在线对端当本机智能团队成员管理：`federation_team`（list/set/remove）维护 peerId → `{role, description}` 的角色画像，按宪法 §1.2 属于【本机设置】，有界 64 条，落盘 `var/federation-team.json`（可配 `teamStoreDir`），**不做跨主机同步**，不采集路径/IP/令牌；`federation-peers` system prompt 对在线成员追加 `role: …` 与职责，让本地 agent 知道该派给谁。新增 `federation_tasks` 任务板：把 `daemon.statusSnapshot()` 的在途任务与 `asyncResults` 的已完成结果按 callId 合并，带 peer/role/status/text/绝对时间，支持 `callId`/`peer`/`role`/`status` 过滤——后台派活后可继续干活、随时回看任务板。两个新工具加入派活会话 `FED_DENIED_TOOLS`，防止被派活方反向管理本机成员。回归 `test/team-management.mjs`（角色落盘、prompt 注入、任务板按角色过滤）。

面板可视化与本机管理面：`/federation/team`（GET/POST/DELETE）与 `/federation/tasks`（GET 按 callId/peer/role/status 过滤）是本机管理面端点（宪法 §1.1 例外，不跨主机同步），供设置页顶部「智能团队」卡片渲染成员角色编辑与任务板；`/federation/peers` 对在线成员带 `role`/`description`。输入框工具行与输入框下方状态条统一 `border-radius:999px` 胶囊样式，浮层列成员角色徽章与最近任务，点开可直接快速派活。回归 `test/team-ui-api.mjs`。

### 第三批：附件绑定 / 验收回执 / 副作用分级 / 串行队列（0.0.26 未发布）

沿用只增字段、不改 wire 语义的兼容纪律，`invoke` 帧与 `params` 只增可选字段，固定失败码集合不变：

- **附件随任务绑定**：`federation_dispatch` 增 `attachments?: string[]`（本地路径，受 `isFileSendAllowed` 白名单与 `fileTransfer.maxFileBytes` 约束）。派活前逐件经 `fileTransfer.send` 分片送达对端，invoke 帧 `params.fedAttachments` 只带 `{name,size,sha256}` 元数据（单帧 16KB 上限内）；对端 executor 在首条 user message 注入已收到附件清单，提示用 `federation_file read` 读取；回执带 `artifactRefs`。
- **结构化验收回执**：`federation_dispatch` 增 `acceptance?: string[]`（期望字段名），经 `params.fedAcceptance` 传对端，executor 在 prompt 要求最终回复末尾附 JSON 代码块，成功后解析并按字段收敛成 `acceptance` 回执；`federation_result` 可按 `idempotencyKey`/`sessionId` 从落盘索引检索。
- **副作用权限分级**：`federation_dispatch` 增 `allowedEffects?: 'read-only'|'profile-write'|'full'`，经 `params.fedAllowedEffects` 传对端；`read-only` 在 `FED_DENIED_TOOLS` 基础上动态追加写类工具禁用并附授权级别提示，默认 `full` 保持旧行为。
- **每 target 串行队列**：`federation_dispatch` 工具层按 target 串行（有界，每 target 最多 8 个待执行），避免并发派活 dispose 在途会话；REST `/federation/invoke/batch` 不经过该工具层，合法 batch 并发语义不变。

回归 `test/third-batch.mjs`（新增：附件元数据/白名单、acceptance 解析、read-only 禁写、串行队列、结果索引）。

### 第四批：全量可靠性修正（0.0.27 未发布）

对照本机与 win10 的 5 次派活记录和 0.0.26 源码，修「活干完、回执丢」与契约缺口；wire 只增字段与新帧，能力位只增不撤。

- **HMR/卸载在途收尾**：`daemon.close(reason)` 接受 `reload-interrupted`；ctx.effect 卸载时把在途 outbound 结算写 `onSettled`（落 `var/federation-results`）并返回固定码 `reload-interrupted`，入站 `idem.begin` 的任务同步在幂等表落 `reload-interrupted`，对端重放不再悬挂。
- **结算落盘 + 迟到回填（新帧）**：`idempotencyDir` 默认 `var/federation-idem`、`invokeStoreDir` 默认 `var/federation-invoke`、`resultStoreDir` 默认 `var/federation-results`（显式 `'none'` 才禁用）；所有派活（含 `wait:true` 同步派发、超时、重载中断）统一写结果表。daemon 新增有界 `lateWatchers`（TTL 30 分钟），超时后到达的 `invoke-done` 触发 `onLateResult` 回填；新增 `invoke-reconcile` / `invoke-reconcile-resp` 按 `callId` / `idempotencyKey` 查对端幂等表与已结算缓存，无需重派；新增 `invoke-results-query` / `invoke-results-resp` 回最近结算索引（不含正文防超帧）。`invoke-done` 失败分支新增 `missing` / `acceptance` / `reloadInterrupted` 字段。入口：`federation_result {reconcile:true|history:true}`、`federation_tasks {includeRemote:true}`。
- **串行队列下移入站层**：`createTargetQueue` 抽到 `host/target-queue.js`；出站按 `target` 在 `daemon.invoke` 排队，入站按本机身份单键串行执行 `executor.run`，统一覆盖工具层、REST `/invoke`、`/invoke/batch`、`/invoke/stream`、@成员快捷派活。**契约变化**：REST batch 同 target 由并发改为串行（这是消除并发 dispose 的必要修正）；`invoke-status` / `invoke-reconcile` 等查询帧不排队；满队列回固定码 `busy`。
- **会话续接与跨节点任务板**：`recentSessions` 落盘 `var/federation-sessions.json`，同 target 未显式给 `sessionId` 时自动复用最近 `fed-` 会话（`autoResumeSession:false` 可关）；结果表启动时从 `index.json` 回放；任务板合并本机在途/结果表/invokeStore 失败历史与在线 peer 的在途、最近结算索引。
- **严格验收**：`acceptanceStrict:true` 经 `params.fedAcceptanceStrict` 传对端，`validateAcceptance` 要求全部字段存在且非空，否则返回固定码 `acceptance-incomplete` + `missing`，不再 `ok:true`。
- **副作用分级与 fail-closed**：`profile-write` 在 deny 集追加 `plugin_manager` / `install_bundle` / `adb_sh` 等越界工具；`installFedExecutionGuards` 在 `tools.restrict` 缺席时尝试 `tools.guard` 兜底，两者皆无则返回 `degraded`，**含 `full` 在内的所有授权**都收敛为 `capability-forbidden` 并写审计 `fed-guard-degraded`（`allowGuardDegradation:true` 可显式放宽）。
- **契约能力门控与时钟统一**：hello 能力位追加 `dispatch-v2`（0.0.26 新参数）与 `dispatch-v3`（严格验收/主动核对），只增不撤；`checkDispatchFeatures` 在派活前校验，严格模式回 `unsupported-capability` + `missing`，默认显式降级并标 `capabilityDegraded`。回执主时间 `startedAt`/`endedAt`/`durationMs` 统一取发起端时钟，对端时间另放 `remoteStartedAt`/`remoteEndedAt`（跨主机时钟不同步时不误判时序）。

回归 `test/reliability-fixes.mjs`（7 项全覆盖）+ `test/capabilities.mjs` + `test/third-batch.mjs`；`npm run check` 全绿。完整调查见工作区 `调查报告-dsh-federation全量缺陷与修正报告-20261222.md`。

### 0.0.28 修订（2026-12-23）

双端上线后补三项：①`normalizeDispatcherClock` 把 `onLateResult` 与两条 `reconcile` 回填路径的对端结算时间换算到发起端时钟，对端时间保留 `remoteStartedAt`/`remoteEndedAt`；②`allowGuardDegradation` 加入设置面板可编辑白名单，`/federation/diagnostics` 新增 `dispatchGuard` 检查项暴露 `tools.restrict` 缺席的 fail-closed 降级；③幂等默认落盘由 `index.js` 装配层注入（daemon 自身默认纯内存），避免直接构造 daemon 的测试共用磁盘导致固定 callId 跨用例重放。回归 `test/reliability-fixes.mjs` #8。

### 超时透传、进度可见与运行期续时（0.0.28 追加，2026-12-23）

- **`invoke` 帧可选 `timeoutMs`**（typedef 已声明，本次落地发/收）：`daemon.invoke` 把夹紧到 `1000..3600000` 的单次 `timeoutMs` 随帧发出，对端 `onEnvelope` 透传给 `onInvoke`，执行器用 `deadline = { ms, extended }` 取代固定闭包超时；不传时回落对端 `config.timeoutMs`（默认 90000）。旧 peer 忽略该字段，向后兼容。
- **新帧 `invoke-extend` / `invoke-extend-resp`**（只增不撤，能力位 `extend-v1`）：派活方 daemon 对在途 callId 发 `{requestId, callId, extendMs}`，对端仅校验 `controller.owner === from` 后更新 `deadline.ms`，双方同步顺延本地 timer；`1000..3600000ms`/次、最多 5 次、累计截止不超过 `startedAt + 30 分钟`，非法/越界/非派活方/已结算一律回既有固定码 `invalid-params` 或 `busy`，审计记 `invoke-extended`。入口 `federation_extend`（加入 `FED_DENIED_TOOLS` 防反向续时）。
- **进度字段只增**：`taskProgress` 增 `lastEventAt`/`chunkCount`/`timeoutMs`/`deadlineMs`/`extendedCount`，`statusSnapshot` 与 `invoke-status-resp` 同步带 `remainingMs`；`federation_status` 增 `followMs`（0–30000ms，最多 5 轮/3s 间隔）返回进度时间线。
- **后台会话续接修复**：`wait:false` 后台成功也调用 `rememberSession`，让 0.0.27 的自动续接对后台派活生效。
- **通用本机自举（E）**：`bootstrapLocalEnvironment()` 按 `process.platform` 动态探测运行时与执行入口、读本机 PATH 来源，缓存到本机 `var/federation-env.json`，提示注入 `fed-` 会话首条消息（排在 FED_GUARD 之后）；`hello` 只报布尔 `bootstrapReady`，任何路径不进帧/回执。不固化主机名、盘符、安装目录或端口（见工程宪法 §1.3）。
- 回归 `test/dispatch-progress.mjs` + `test/capabilities.mjs` + `test/loop-chain.mjs`（动态端口）。

### 安全审查加固（0.0.28 追加，2026-12-23）

按双端安全审查报告（本机 + Gitee 克隆独立复核，结果一致）修复，帧名与既有字段不变，仅收紧归属与拒绝语义，保持功能完整：

- **入站帧归属校验（H1）**：`settledByCallId` 与 `IdempotencyStore` 记录归属 peer（`owner`）；`invoke-reconcile` / `invoke-status` / `invoke-cancel` 只认请求方自己的结算与在途任务。跨 peer 核对返回 `ok:false` + 固定码 `capability-forbidden`（`invoke-reconcile-resp` 透传 `ok`/`code`），跨 peer 取消写审计 `invoke-cancel-denied` 并忽略。
- **幂等键 peer 命名空间（H2）**：入站 `idempotencyKey || callId` 改为 `sha256(from + \0 + clean)`（64 hex，满足 `KEY_RE`），跨 peer 同键不再互相重放或抢占；同 peer 重放语义不变。
- **read-only 禁单补齐（H3）**：`FED_READ_ONLY_DENIED` 包含 `FED_PROFILE_WRITE_DENIED` 与 `run_code` / `cua_run_code` / `codebuddy_ask`；`read-only ⊇ profile-write ⊇ FED_DENIED_TOOLS`。
- **传输与执行加固（M1/M2/M6/M7/M8）**：direct 非回环监听缺 `authToken` 时 daemon 不启用（管理面 `/federation/diagnostics` 仍可达，报 `authToken: error`）；`hello` token 用 SHA-256 + `timingSafeEqual` 恒定时间比较，未绑定 socket 8s 握手超时；`via` 在执行层不再截断（daemon `MAX_VIA_HOPS=64` 且超长拒帧）；hello 自报画像与成员备注字符白名单净化；`iroh-tunnel.js` 的 ticket 日志与异常文本脱敏；`MeshManager` 透传 `blockedPeers`。
- **低危收敛**：config 诊断只回 gitToken 来源类别；文件发送白名单先 `realpath`；`loop-guard` 跳数对齐 64；CI 资产名 basename 校验。
- **本轮保留的兼容项**：`sharedSecret` 派生算法、`fileAuthRequired` 默认值、`full` 授权降级与 `invoke-results-query` 未过滤 owner；已按用户「测试版不用向前兼容」在下一节全部移除。
- 回归 `test/security-hardening-20261223.mjs` + `test/reliability-fixes.mjs`；`npm run check` 全绿。

### FED2 密文帧与每连接抗重放窗口

测试版不向前兼容：`host/crypto.js` 的 `deriveKey` 由单次 SHA-256 改 `scryptSync` 慢哈希派生主密钥，`encryptLine` 每帧随机 16B salt 经 `hkdfSync` 派生独立帧密钥 + 12B IV AES-256-GCM，线格式升 `FED2.<saltB64>.<ivB64>.<tagB64>.<ctB64>`；无前缀、旧 `FED1.`、明文与认证失败一律返回 `null`。`LocalTcpTransport.accept` 每连接建 4096 条 SHA-256 密文帧 FIFO 窗口（`createLineReplayGuard`），重复密文帧拒收并写审计 `cipher-replay`；窗口按连接独立，避免 `helloCache` 在新连接重放 hello 被误判。双端必须同步升级。回归 `test/audit-fixes.mjs` + `test/encryption.mjs` + `test/security-hardening-20261223.mjs`。

### full 授权同样 fail-closed 与 tools.guard 兜底

内核 `ToolsService` 同时提供 `restrict`（作用域级禁单）与 `guard`（执行期硬拒绝，返回字符串即拒）。`installFedExecutionGuards` 先试 `restrict`，再试 `guard(exec => denySet.has(exec.name) ? ... : undefined)` 兜底；两者皆无则无条件 `degraded`，`executor` 对含 `full` 在内的所有授权收敛 `capability-forbidden`（`allowGuardDegradation:true` 可显式放宽）。这样既去掉 `full` 兼容口子，又不打断当前缺少 `tools.restrict` 的内核派活。回归 `test/reliability-fixes.mjs` #6 + `test/security-hardening-20261223.mjs`。

### 测试版去兼容全量加固（2026-12-23 追加）

用户明确「现在是测试版本，能改则改。功能完整就好，不用向前兼容」，移除上一轮全部兼容保留项：①`fileAuthRequired` 默认 `true`（`index.js` / `daemon.js` 均改 `!== false`，显式 `false` 关闭）；②`invoke-results-query` 先按 `settledOwnerByCallId` 过滤 `owner === from` 再取最近 limit 条，第三方无法枚举他人结算索引，任务板 `federation_tasks {includeRemote:true}` 仍可读自己派给对端的结算；③上述 `FED2` 密钥派生与抗重放窗口；④上述 `full` 授权 fail-closed 与 `tools.guard` 兜底。回归 `test/security-hardening-20261223.mjs` + `test/file-transfer.mjs` + `npm run check` 全绿（50 套 e2e + pack）；issue 本地留档 `调查报告/issue-本地留档-20261223-compat-off.md`。

### 0.0.29 复审残留 R1–R12 全量修复（2026-12-23 追加）

按 win10 独立复审报告（工作区 `调查报告-dsh-federation-0.0.29安全复审-20261223.md`）修复 12 条待办：R1 `waitForLocalPort` 异常路径套 `redactTicket` 并补真实异常路径断言（消除只测函数本身的假绿）；R2 `FED_PROFILE_WRITE_DENIED` 纳入 `run_code`/`cua_run_code`/`codebuddy_ask`；R3 工具层 via 上限对齐 daemon `MAX_VIA_HOPS=64`，REST `/federation/invoke` 前置本机 peerId、校验 `x-dsh-session-id`；R4 非回环 direct 与 iroh/mesh 均强制 `authToken`，且已绑定 socket 的后续 hello 仍恒定时间校验 token；R5 CI `MIRROR_PAT` 改一次性 `git -c http.extraheader` 传凭据，不写 `.git/config`；R6/R7 会合服务默认回环绑定、禁静默开放模式、token 改 `timingSafeEqual` 与 Header 认证；R8 下载器只允许同 origin 重定向、REST 下载只回资产名与校验值；R9 同名文件改 `-2` 序号 + `wx` 不覆盖，结果/历史落盘目录 `0o700`、文件 `0o600`；R10 审计只记脱敏类别、`FED_DEBUG` 脱敏、显式 iroh 二进制校验与可选 `IROH_SERVE_SHA256`（后续 M4 起钉扎不匹配改为 fail-closed）；R11 `client.js` 引用标签白名单转义；R12 5 套测试改 `resolveIrohBinary()` 动态探测 + 平台资产分支。`npm run check` 全绿（50 套 e2e + pack，99 处 PASS）；issue 本地留档 `调查报告/issue-本地留档-20261223-r1-r12.md`。

### 第三轮本地复审 H1/H2 与 M3–M6 修复（2026-12-23 追加）

按工作区 `调查报告-dsh-federation本地安全复审-20261223.md` 修复（issue 本地留档 `调查报告/issue-本地留档-20261223-h1-m6.md`）：

- **H1 认证前不泄露 authToken**：`LocalTcpTransport.accept` 不再向未绑定 socket 写 `helloCache`，`broadcast` 只写已绑定 socket；`broadcast(hello)` 缓存 `selfHello`，`maintainDial()` 连上后先发带 token 的 hello，`resolveFrom` 校验通过并绑定后才回发服务端 hello。握手顺序变化，双端须同步升级。
- **H2 真实内核工具禁单**：`FED_PROFILE_WRITE_DENIED` 补 `bash`/`pwsh`/`shell`/`exec`/`str_replace_editor`，`FED_READ_ONLY_DENIED` 为其超集，堵住借 shell 装包/改全局配置/直调 REST 绕过。
- **M3 REST 会话 via 绑定**：`host/executor.js` 维护有界 `sessionId → federationVia` 注册表（`rememberSessionVia`/`getSessionVia`）；REST `/federation/invoke` 带 `sessionId`/`x-dsh-session-id` 时优先取注册表可信链替换 `body.via`，`fed-` 前缀仍 fail-closed。
- **M4 sha256 钉扎 fail-closed**：显式 `IROH_SERVE_SHA256` 不匹配直接抛 `IROH_SHA256_MISMATCH`（不回落下载/PATH）；`IrohTunnel` 与 config 诊断均传 logger 透出拒绝原因。
- **M5 结果落盘禁用与权限**：`resultStoreDir='none'` 与 `invokeStoreDir` 同口径置空禁用；`InvokeStore` 与结果表初始化 `chmodSync` 收紧既有 `0o644` 文件为 `0o600`（Windows 容错）。
- **M6 PTC 保留名兼容**：内核 `tools.restrict` 禁止命名 `run_code`，`installFedExecutionGuards` 从 restrict 禁单剔除该保留名并叠加执行期 `tools.guard`（完整 deny 集）双层硬守卫；测试替身复现真实保留名校验。
- 回归：`test/security-hardening-20261223.mjs` 新增 H1/H2/M4/M5 真实运行时断言，`test/context.mjs` 新增 M3 REST 运行时断言与 `resultStoreDir='none'` 断言；`npm run check` 全绿（50 套 e2e + pack，102 处 PASS）。

### 派活硬守卫诊断与能力位前置协商（0.0.30 追加，2026-12-23）

- **只增能力位 `dispatch-guard-v1`**：仅当本端内核提供 `tools.restrict` 与 `tools.guard`（启动期只探 `typeof`、不调用）或显式开启 `allowGuardDegradation` 时，才在 hello 宣告该位；`host/daemon.js` 通过 `buildHello()` / `updateAdvertisedCapabilities()` 重建并重播 hello，心跳帧同步发新能力集；首次入站派活再以 `agent.ctx.tools` 复核。
- **派活前守卫门禁**：`dispatchGuardMissing(peerCaps)` 对已 hello 但未宣告 `dispatch-guard-v1` 的对端前置回 `unsupported-capability` + `missing: ['dispatch-guard-v1']` 与修复提示（升级内核或显式开启 `allowGuardDegradation`），不再白建 agent 后拿模糊的 `capability-forbidden`；未 hello 完的老 peer 兼容放行。
- **诊断不依赖审计落盘**：`installFedExecutionGuards` 返回 `probe: { restrict, guard }`，`createAgentExecutor` 新增 `onGuardState` 同步上报内存状态；`/federation/diagnostics` 的 `dispatchGuard` 读内存状态并合并审计历史，打印 `reason` 与内核探测结果，`auditLogDir` 留空时不再报假 `ok`。
- **失败回执只增 `detail`**：M9 fail-closed 的 `capability-forbidden` 回执附 `detail`（缺席原因 + 修复指引），经 `invoke-done` 失败帧透传（≤400 字）；默认 fail-closed 与 `allowGuardDegradation` 语义不变。
- 回归：`test/dispatch-guard-diagnostics.mjs` + `test/capabilities.mjs` + `test/team-management.mjs`；`npm run check` 全绿（51 套 e2e + pack）。issue 本地留档 `调查报告/issue-本地留档-派活守卫诊断与能力协商-20261223.md`。

### 私密会合仓 token 自动派生 authToken（0.0.31 追加，2026-12-23）

- **单向确定性派生**：`host/crypto.js` 的 `deriveAuthToken(sourceToken, scope)` 用 HKDF-SHA256 + 固定 salt + `dsh-federation-frame-auth-v1|<scope>` info，输出 64 hex；同源同 scope 两端一致，单向不可反推 `gitToken`，scope 按 `git:<platform>:<repo>` 或 `rendezvous:<network|url>` 隔离。
- **装配口径**：`index.js` 先解析 `gitTokenLoaded`，在 `config.authToken` 留空时按会合后端从 `gitToken`（git）或 `rendezvousToken`（http）派生；两端共享同一私密会合 token 即自动一致，免手填。显式 `authToken` 仍优先，两者皆无仍 fail-closed。
- **不回显明文**：`/federation/config` 与 `/federation/diagnostics` 只报 `authTokenSource` 类别（`config`/`derived:git`/`derived:rendezvous`/`none`）与布尔存在性，不回显源 token 或派生值；`FED2.` 帧格式与 H1 握手顺序不变。
- 回归：`test/auth-token-derivation.mjs`；`npm run check` 全绿（52 套 e2e + pack）。issue 本地留档 `调查报告/issue-本地留档-私密会合token自动派生authToken-20261223.md`。

### 0.0.33 派活守卫探测自锁修复（2026-12-23 追加）

0.0.32 的 `index.js` 启动期用宿主 `ctx.get('tools')` 探测 `restrict`/`guard` 决定是否宣告 `dispatch-guard-v1`；但 cordis 宿主沙箱 `sandboxTools`（`dsh-cordis-host-runner/lib/index.js:630-639`）刻意只暴露 `register`/`schemas`/`get`，不暴露这两项（安全设计，防止插件绕过 `ToolsService.execute` 的身份/策略管线），故任何 0.3.0-rc.3 宿主插件都会判守卫缺席。执行期 `installFedExecutionGuards`（`host/executor.js:156`）实际使用 `agent.ctx.tools`（派活 agent 作用域，有 `restrict`/`guard`），本可在首次派活后经 `onGuardState` 动态补宣告能力位；但 `dispatchGuardMissing` 前置拒绝又挡住首次派活，形成双向自锁。

修复：启动期不再以宿主沙箱探测否决能力位，0.0.32+ 乐观宣告 `dispatch-guard-v1`；首次派活由 `agent.ctx.tools` 强制执行硬守卫，`onGuardState` 实测 `installed!==true && !allowGuardDegradation` 时立即撤回能力位并 fail-closed；`/federation/peers` 的 `self.capabilities` 改走 `capabilitiesForGuard(dispatchGuardReady)` 与 hello 一致；诊断文案说明宿主沙箱仅供诊断、执行期以 `agent.ctx.tools` 为准。保留硬守卫与 fail-closed，无需开启 `allowGuardDegradation`，也不改内核沙箱。回归 `test/dispatch-guard-diagnostics.mjs` 新增 cordis 宿主沙箱运行时断言；`npm run check` EXIT=0（52 套 e2e + pack，113 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-20261223-guard-probe-deadlock.md`。

### 守卫 catch 吞异常 = 诊断盲区（0.0.34 追加，2026-12-23）

0.0.33 的 `installFedExecutionGuards`（`host/executor.js:156`）对 `restrict({deny})`（第 183 行）与 `guard(...)`（第 173 行）用空 `catch {}` 吞掉异常，统一回 `reason='tools.restrict and tools.guard unavailable'`；而 `/federation/diagnostics` 的 `kernelGuardProbe` 读 cordis 宿主沙箱 `ctx.get('tools')` 恒双 false。于是同版本三端均无法区分「`agent.ctx.tools` 确实没有 `restrict`/`guard`」与「二者存在但 `restrict()` 调用抛错（如 deny 列表或作用域不兼容）」，只能反复重载插件、重演 M9 降级循环。

修复：两个 catch 捕获真实异常，经 `guardErrorDetail()` 脱敏（剥离 Windows/Unix 绝对路径与长随机串、单条限长 120 字）后收集为 `diagnostics`（`restrict-threw:` / `guard-threw:`）；固定 `reason` 与 `capability-forbidden` 码不变；`diagnostics` 透传 `onGuardState`、`onGuardFailure('fed-guard-degraded')`、fail-closed `detail`（≤400 字）与 `/federation/diagnostics` 的 `dispatchGuard` 检查项文案。同批修派活方收不到原因：`host/daemon.js` 收到 `invoke-done` 失败帧时透传 `framed.detail`（≤400 字），`federation_dispatch` 输出 schema 与渲染、`federation_result` 均展示 `detail`，`unsupported-capability` 提示改为引导核对 `/federation/diagnostics` 的 `dispatchGuard`。失败文本不回显宿主绝对路径。回归 `test/dispatch-guard-diagnostics.mjs` 第 7/8 组；`npm run check` 全绿。issue 本地留档 `调查报告/issue-本地留档-20261223-guard-catch诊断盲区.md`。

### 没取证就改守卫 = 盲发版本（2026-12-23 追加）

三端同为 DSH `0.3.0-rc.3` + `dsh-federation@0.0.33` 时，连续 0.0.30 / 0.0.32 / 0.0.33 都在守卫链路上改版本而未拿到接活端真实异常，回执又只给固定码 `capability-forbidden`，导致每版靠推断、反复降级。宪法 §2.5 据此确立「先取证 → 再 issue → 再动手」：无新运行态证据不许改代码、不许发新版本；跨主机问题必须取到接活端 `/federation/diagnostics` 完整文案与真实异常；自建取证脚本/替身本身须验证，若报错可能来自 harness（如手工 `ctx.extend({tools})` 绕过 cordis `createTraceable` 的 `this.ctx` 绑定），先排除假证据再据此改代码；同一问题连发两版未解即停发回取证。

### 守卫方法解构丢失 this 绑定（2026-12-26 追加）

补 `AuditLog.record` 落盘 `diagnostics` 后，双端 0.0.34 入站派活的真实异常终于可见：
`restrict-threw: Cannot read properties of undefined (reading 'ctx')` 与 `guard-threw: Cannot read properties of undefined (reading 'guards')`。

根因在 `host/executor.js` 的 `installFedExecutionGuards`：`const restrict = actx?.tools?.restrict` / `const guard = actx?.tools?.guard` 把方法解构后裸调。Cordis `createTraceable` 的 `createShadowMethod` 依赖调用时的 receiver（`this`）提供 agent scope ctx，而内核 `@deepseek-ai/dsh-tools` 的 `ToolsService.restrict()` 读 `this.ctx`（`scopeOf(this.ctx)`）、`guard()` 读 `this.guards.effect(this.ctx, ...)`；解构导致 `this === undefined`（ESM 严格模式），两个守卫必抛 TypeError，M9 fail-closed 拒绝入站派活并撤回 `dispatch-guard-v1`，派活方 `dispatchGuardMissing` 前置拒绝，形成双向自锁。之前在「没取证就改守卫」中被当作「测试替身假证据」的 `this.ctx` 绑定问题，实际正是生产代码自身的缺陷。

修复：`installFedExecutionGuards` 保留 `actx.tools` receiver，改以 `tools.restrict({deny})` / `tools.guard(exec => ...)` 调用；`probe` 仍按 `typeof tools?.restrict === 'function'` 计算。回归 `test/dispatch-guard-diagnostics.mjs` 第 9 组（审计落 `diagnostics`）与第 10 组（`this` 敏感 ToolsService stub 断言安装成功且无异常）。issue 本地留档 `调查报告/issue-本地留档-守卫方法解构丢失this绑定-20261226.md`。

### executor 异常空吞 = runtime-error 盲区（2026-12-26 追加）

守卫修好后双端 0.0.34 开始双向派活 `[ok]`，但 17:22 起 win10 端突然连续立即返回裸 `runtime-error`（<1s），`federation_dispatch` 无 `[失败原因]`、审计无 `fed-guard-degraded`，无法区分 `agentLoop.create` 抛错、模型调用失败还是空正文。根因是 `host/executor.js` 的 `agentLoop.create` catch 空吞，空正文与 run 异常也不带 `detail`；而 `host/daemon.js:1218` / `:1043` 与工具层早已具备 `detail` 全链路透传能力，异常原因在 executor 层被丢弃。

修复：三处补脱敏 `detail`——`agent-create-failed: …` / `agent-run-failed: …`（复用 `guardErrorDetail()`，剥离宿主绝对路径与长随机串，限长 120 字）与 `empty-assistant-text`。回归 `test/dispatch-guard-diagnostics.mjs` 第 11 组；issue 本地留档 `调查报告/issue-本地留档-executor异常吞没诊断盲区-20261226.md`。

### daemon onInvoke 空吞 = 裸 runtime-error（2026-12-26 追加）

win10 装上含 executor detail 的包（sha256 `607728b6…`）后仍立即回裸 `runtime-error`、`federation_dispatch` 无 `[失败原因]`。补查发现 `host/daemon.js:1235` 的 `onInvoke` catch 同样空吞异常，直接回裸 `runtime-error` 且不写 `detail`；`transport.send` catch 亦然。若异常发生在 `targetQueue.run` / `executor.run` 外层或 daemon 内部（`#rememberSettled`、`reply` 等），executor 补的 detail 根本进不了 `invoke-done` 帧。

修复：两处补同口径脱敏 `detail`（`invoke-internal-error: …` / `transport-send-failed`，剥离宿主绝对路径与长随机串，限长 120 字），第 12 组回归 PASS，确保任何失败路径都带归因。

### invoke() 失败 entry 丢 detail（2026-12-26 追加）

win10 17:59:51 重启并确认运行含 `invoke-internal-error` 的新包后，派活仍无 `[失败原因]`。逐行复核 `index.js` 的 `invoke()`（1087–1195）发现真正断点在本机：失败 `entry`（1156–1167，同时供 `recordResult` 落结果表）与 `if (!result.ok) return {...}`（1184–1193）两处均未带 `result.detail`；对端 `invoke-done` 与 `host/daemon.js:1043` 已透传的 `detail` 全被这里截断。0.0.34 第 8 组回归只测 daemon 层与 schema/render 字符串，未测 `invoke()` 的 entry 构造，形成假绿。

修复：两处补 `...(typeof result.detail === 'string' ? { detail: result.detail } : {})`，第 8 组补断言两处透传。

### autoResumeSession 撞已存在 session（2026-12-26 追加）

detail 链路打通后，win10 入站立即暴露真实异常 `agent-create-failed: session "<redacted>" already exists`（内核 `dsh-session-store/lib/index.js:1266` 的 `if (this.store.has(id)) throw new Error(...)`）。0.0.27 的自动续接让同 target 复用本机 `var/federation-sessions.json` 里最近 `fed-` 会话 ID，但 `executor.js` 用 `ctx.agentLoop.create(state.sessionId, ...)` 是**新建语义**；win10 端该持久化会话在重启后仍在，于是每次入站派活必抛 `already exists`，连续 `runtime-error` 全断（而 win10 → 本机出站正常，因其未复用该 ID）。

修复：`executor.js` 捕获 `already exists` 时降级新建同 `fed-` 前缀会话一次并标 `sessionRecreated:true`，守卫、防回环与错误脱敏不变；第 13 组回归 PASS。issue 本地留档 `调查报告/issue-本地留档-executor异常吞没诊断盲区-20261226.md`。

### 续接会话 UNKNOWN_MODEL 无回退（2026-12-26 追加）

`turn/end.data.reason` 脱敏摘要给出最终真因：`error:UNKNOWN_MODEL (pi-ai provider "workbuddy" has no configured model "hy4flash-free")`。跨主机 `modelChain` 不一致时，win10 首候选 `workbuddy/hy4flash-free` 在其内核未配置；而 `executor.js:704` 对续接会话（`autoResumeSession` 带 `sessionId`）强制 `candidates = fallbackChain.slice(0, 1)`，只试首候选、禁止回退，于是每次必 `UNKNOWN_MODEL` → 空正文 → `runtime-error`。dsh-go 首候选可用故正常。

修复：仅对 `UNKNOWN_MODEL`（模型不存在，属跨主机配置差异）开特例——续接会话首候选报该错时，允许沿 `fallbackChain` 在同一会话通过 `state.agent.model.select` 切下一个模型，不新建会话；普通 `runtime-error`/timeout/cancelled 仍不回退。`test/model-fallback.mjs` 新增 `resume-unknown-model` 回归并保留既有「显式 sessionId 不回退」断言。

### 0.4.0 移除 agentLoop.create

DSH 0.4.0-alpha.2 起 `ctx.agentLoop.create(sessionId, agentOptions, meta)` 已移除，建 agent 改用 `ctx.agents.create({ sessionId, agentOptions, meta })`，返回 `{ agent, dispose }`（executor 取 `agent` 后沿用既有 `followup`/`whenIdle`/`session.ownEvents` 流程）。

`agents` 不进静态 `inject`：0.3.x 没有这个服务，写进硬依赖会让 0.3.x 整包激活失败。`host/executor.js` 用 `ctx.get('agents', false)` 做可选探测（与既有非 baseline 服务同口径），探测到 `create` 方法就走 `ctx.agents.create`，否则回落 `ctx.agentLoop.create`；`autoResumeSession` 撞已存在会话时的重建也走同一个 `createFedAgent`，两条路径不会分叉。静态 `inject: ['webServer', 'agentLoop']` 保持不变（`agentLoop` 服务在 0.4.x 仍存在，只是没有 `create` 方法）。

回归：现有测试替身仍 stub `agentLoop`，覆盖 0.3.x 回落路径；0.4.x 的 `ctx.agents.create` 分支尚无独立 stub 断言。`npm run check` EXIT=0。issue 本地留档 `调查报告/issue-本地留档-20261229-compat-040.md`。
