# dsh-federation 技术参考

面向开发者与自动化工具的完整技术细节。人看的快速上手见根目录 [README.md](../README.md)。本协议与实现细节见 [DETAIL.zh.md](DETAIL.zh.md)。

## 配置字段

在 DSH 的 `cordis.patch.yml` 里 override `federation-panel` 的 `config`。改完都会让插件重载（daemon 用新配置重建，无需重启内核）。

```yaml
- id: federation-panel
  config:
    peerId: peer-a          # 本机唯一身份
    listenPort: 43010       # 本机 TCP 监听；留空或 0 = 默认 43010（非常用端口）
    listenHost: '127.0.0.1' # 绑定地址；0.0.0.0 跨网段
    allowedPeers: [peer-b]  # 允许派活的对端；留空 = 接收所有（黑名单仍生效）
    blockedPeers: []        # 拒绝连接的节点；优先于白名单
    dialHost: ''            # 主动拨号目标（一端配即可）
    dialPort: 0
    transportMode: iroh     # direct | iroh | mesh；默认 iroh
    authToken: ''           # direct 非回环监听 / iroh 必填
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: low
    modelChain: []          # 有序模型回退链 [{provider,model,reasoningEffort?}]，第 1 个主模型不可用自动切下一个；空=单模型/宿主默认
    cwd: ''                 # 派活会话的工作目录；留空取宿主默认工作目录，再兜底进程 cwd（务必明确，勿落 _no-cwd）
    timeoutMs: 90000
    idempotencyDir: ''      # 幂等键持久化目录；默认 var/federation-idem；显式 'none' 才禁用（失败也落表）
    invokeStoreDir: ''      # 派活历史；默认 var/federation-invoke；'none' 禁用
    resultStoreDir: ''      # 结果表；默认 var/federation-results
    allowGuardDegradation: false  # 内核 tools.restrict / tools.guard 均缺席时 fail-closed（含 full）；true 可显式放宽
    fileAuthRequired: true  # 入站 file-offer 高危门禁；显式 false 关闭
    idempotencyMaxLines: 1000
    idempotencyTtlMs: 600000
    permissionMode: default # default|auto|full-access|bypass；默认高危需审批+超时拒绝
    peerPermissions: {}     # 按 peerId 的高危授权 {peerId:{highRiskGranted:true}}
    approvalTimeoutMs: 30000 # 待审批超时，超时按默认拒绝收敛（无人值守不挂起）
    invokeStoreDir: ''      # 派活历史：填目录=JSONL 落盘；留空=仅内存
    invokeMaxLines: 1000
    resultStoreDir: ''      # 后台派活结果：填目录=按 callId 落盘 JSON；留空=默认 var/federation-results（重启可查、全文经 resultPath/read 取）
    auditLogDir: ''         # 安全审计：填目录=落盘；留空=禁用
    queueOffline: false     # true=目标离线时入队，上线自动 flush
    peerCapabilities: {}    # 例：{ peer-b: [agent, echo], peer-c: [] }
    fileTransferDir: 'federation-files'  # 接收目录；空字符串=禁用（不用 /tmp）
    fileTransferMaxBytes: 8388608        # 单文件上限 8MB
    fileTransferChunkBytes: 24576        # 分片 24KB（base64 后 32KB，单帧 < 64KB）
```

只需填 `peerId` 即启用（`listenPort` 留空或 0 自动取默认 43010），否则面板显示「未启用」。

**联机规则（面板顶部有同样一段人话说明）**：

- **每台主机必须不同**：`peerId`（节点唯一标识）、`name`（已取消手填，默认取 `peerId`）。
- **互相通信的两端必须一致**：`authToken`、`transportMode`、`rendezvousBackend`、`rendezvousNetwork`（房间码/网络）、`rendezvousToken`、`gitPlatform` 与 Git 仓库。
- **本机设置即可**：`listenPort`（同机多实例需各自不同，不同主机可相同）、`allowedPeers` / `blockedPeers`、`listenHost`。
- **本机凭据**：`gitToken` 各主机用自己的，只需能读写同一个私有仓库。

`direct` 模式一端填 `dialHost/dialPort` 主动拨号；鉴权统一用 `authToken`：`direct` 监听非回环时必填，`iroh` 必填。

面板「设置」tab 只列必要项（peerId / 端口 / 绑定地址 / 传输模式 / 白名单 / 黑名单 / 共享密钥 / 会合方式），端口、传输模式、会合方式都有默认值；`rendezvousBackend: git`（默认）时 Git 平台下拉与 Git 令牌粘贴框并排（令牌也可走环境变量 / 令牌文件，留空维持原值）。每个字段的说明前带 `【每台唯一】` / `【两端一致】` / `【本机设置】` / `【本机凭据】` 标记，顶部另有整段联机规则。`hostId`、`irohBinary`、`irohTicket`、默认模型自动获取或经会合发现，只读展示来源不进表单；密钥用密码框、只回「是否已设置」不回明文，留空维持原值。保存时若选了 iroh/mesh 且本机尚未安装 iroh-serve，会自动触发下载，不用单独点按钮。保存按钮固定在设置区顶部（不必滚到最底），经 `configEditor` 写回 profile patch 并触发重载；无配置编辑器时点击给明确提示而非静默灰掉。

## REST 端点

所有接口同源，路径前缀 `/federation/`。

### 派活与配置

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/federation/invoke` | 普通派活，一次性返回完整结果 |
| POST | `/federation/invoke/stream` | SSE 流式派活：依次推 `start`（带 callId）→ `chunk`* → `done` |
| POST | `/federation/invoke/cancel` | `{callId}` 取消在途派活，本地立即兑现 `cancelled` 并通知对端中止 |
| POST | `/federation/invoke/batch` | `{targets:[…], capability, params}` 多节点并发派活，各自独立结算 |
| GET | `/federation/invoke/history?limit=&direction=&target=&status=` | 历史记录（最新在前）+ 统计；`invokeStoreDir` 留空时仅内存 |
| GET | `/federation/health` | 传输/peer/会合/任务/房间状态 + 运行时长 + 历史统计 |
| GET | `/federation/config` | 设置面板读：可编辑字段当前值 + 密钥是否已设置（不回明文）+ 自动获取项来源 |
| POST | `/federation/config/save` | 设置面板写：白名单字段校验后经 configEditor 写回 patch；未知字段/非法值拒绝，无编辑器时明确拒绝 |
| POST | `/federation/iroh/download` | 按平台/架构从 AtomGit / Gitee / GitHub 三源竞速下载 iroh-serve，sha256 交叉校验后落盘 `var/iroh/`；返回胜出源与路径 |

### 健壮性

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/federation/audit?limit=&event=&peer=` | 安全审计事件（最新在前）+ 按事件统计 |
| GET | `/federation/diagnostics` | 配置逐项体检，每项 `ok/warn/error` + 修复建议，返回 `healthy/errors/warnings` |

### 模型与文件

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/federation/model` | 查看当前默认模型 + `modelChain` |
| POST | `/federation/model` | `{provider?, model?, reasoningEffort?}` 调整单模型默认，无需重载插件 |
| GET | `/federation/models` | 可用模型目录：按 provider 分组（`modelController.catalog()` 优先，`llm` 降级）；可选服务缺席时 `available=false`，面板降级手填。注册在 daemon 早退之前，未配置也能读 |
| POST | `/federation/file/send` | `{target, path}` 读本机文件发送（大文件走这条）；或 `{target, name, content}` 传 base64 小内容（请求体上限 64KB） |
| GET | `/federation/file/list` | 收到的文件列表（名字/大小/sha256/来源/时间），来源元数据写 `manifest.json`，重启可读 |
| GET | `/federation/file/download?name=` | 下载收到的文件（二进制） |
| POST | `/federation/file/cancel` | `{transferId}` 取消在途传输 |
| POST | `/federation/file/remove` | `{name}` 删除收到的文件及其 manifest 记录 |

### 房间

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/federation/room/send` | `{roomId, text, target?}` 广播或单发 |
| GET | `/federation/room/messages?replay=` | 房间消息（环形缓冲 200 条；`replay=1` 回放落盘） |
| GET | `/federation/room/rooms` | 列出所有房间 |

### 智能团队（本机管理面，不跨主机同步）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/federation/team` | 成员角色画像列表（在线 peer + 已设角色的离线成员，带 role/description/capabilities） |
| POST | `/federation/team` | `{id, role?, description?}` 设置角色/职责，落盘 `var/federation-team.json`（可配 `teamStoreDir`） |
| DELETE | `/federation/team` | `{id}` 清除角色画像 |
| GET | `/federation/tasks?callId=&peer=&role=&status=` | 任务板：合并 daemon 在途任务与 `asyncResults` 后台已完成结果，按 callId/peer/role/status 过滤 |

## 语义与规则

- **取消**：发起方本地 pending 立即 resolve 成 `{ok:false, code:'cancelled'}`，同时发 `invoke-cancel` 帧；对端 daemon 用 `AbortController` 中止执行器，取消后不再回传 chunk。重复取消返回 404。
- **流式**：`start` 事件给出真实 `callId`，`chunk` 是 `text`，`done` 带 `{ok, code?, text, callId}`；取消时 `done.code='cancelled'`。
- **历史**：出站与入站都记（`callId/direction/target/capability/startedAt/endedAt/durationMs/status/code/prompt/text`），prompt 截 500 字、text 截 2000 字。
- **安全审计**：`auditLogDir` 填目录即 JSONL 落盘，记录 `hello-bad-token`、`hello-unlisted`、`frame-invalid`、`cipher-reject`、`invoke-denied-peer`、`invoke-denied-capability`、`invoke-cancelled`、`invoke-timeout`。只记事件与事实，不记令牌/密钥/prompt 全文。
- **能力级 ACL**：`peerCapabilities` 按 peerId 限制可派能力。未列出的 peer 不限制（向后兼容），显式空数组拒绝全部；出站与入站双向执法。
- **离线队列**：`queueOffline: true` 时目标离线派活入队并保持 promise 挂起；对端上线发 hello 时自动 flush，超时收敛成 `{ok:false, code:'timeout', queued:true}`。
- **会话上下文**：`params.sessionId` 复用 agent session（安全字符集 `[A-Za-z0-9_-]{1,128}`，非法值退化为新 UUID）；`params.context` 显式历史消息（string 或 `{role,text|content}`，最多 20 条 / 单条 2000 字 / 总量 16000 字）；`params.model/provider/reasoningEffort` 单次覆盖。派活结果回带 `sessionId/model/provider/reasoningEffort/contextChars/resumed`。
- **模型选择优先级**：单次显式 `params.provider/model/reasoningEffort` > `modelChain`（有序）> 单模型 `provider/model` > 宿主默认。
- **模型故障回退**：`modelChain` 非空时按顺序尝试，**仅在模型级失败**（`create` 抛错 / `whenIdle` 的 `runtime-error` / 空正文）切下一个；`timeout`、`cancelled`、显式 `sessionId` 续接、单次显式 params 覆盖**不回退**。失败尝试不 emit、无重复正文；全部失败回最后一个固定码（不回显宿主路径）。发生回退时结果带 `fallbackUsed: true` 与 `attemptedModels:[…]`。未配 `modelChain` 时行为与旧版一致（向后兼容）。
- **回退同会话切模型**（0.0.17）：整个回退循环固定一个 sessionId；agent 已建成就用内核 `agent.model.select({provider,model,reasoningEffort})` 在当前会话切模型 + `followup` 重投同一任务，**不重新 create 新会话**（内核自动插 `[model changed: …]` 提示、历史连续）；create 失败（无 agent 可复用）才用同一 sessionId 重建，老内核无 `select` 时降级重建并标 `degradedSelect`。成功回执带 `sameSession: true`、有切换时带 `modelSwitches:[…]`。回归 `test/model-fallback.mjs` 断言 create 只 1 次、select 记录、全程 sessionId 一致。
- **会话进度主动查询**（0.0.17）：`invoke-status` / `invoke-status-resp` 帧走 daemon 层 pull——派活方 daemon 主动问、对端 daemon **从在途表直接答**（绕开 agent 会话，卡死也能答）。daemon 维护 `taskProgress` 旁路表（inbound/outbound/queued + 最近 chunk 预览，完成/取消/关闭即清理），快照带 ISO 绝对时间 `startedAt` + `elapsedMs`、不回显宿主路径。入口：`federation_status` 工具、REST `/federation/status`（GET 本机快照 / POST 查对端）、CLI `progress [TARGET [CALLID]]`。旧版对端不认该帧 → `timeout` 降级，peer 离线 → `peer-not-found`；能力位 `status-v1` 只增不撤。回归 `test/status.mjs`。
- **文件传输安全**：复用联邦 `file-*` 帧，name/size/sha256/分片数 offer → 24KB 原始分片（base64 32KB，单帧 < 64KB）→ 接收端校验 sha256 后落盘。文件名拒绝任何路径分隔符与 `..`（中文名允许），单文件上限 8MB，接收端只认 offer 绑定的来源 peer，manifest 有界 200 条；失败只回固定码（`invalid-params` / `payload-too-large` / `checksum-mismatch` / `timeout` / `cancelled` / `runtime-error`），不回显宿主路径。
- **CLI**：`node cli.mjs [--base http://HOST:PORT] <command>`，支持 `status/peers/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket`。`--base` 默认读 `DSH_BASE`，再退回 `http://127.0.0.1:3090`。

## 跨网段（iroh / 会合 / Git）

iroh-serve 是纯 TCP 隧道，只搬字节不碰联邦 NDJSON，只换传输层。

- **二进制**：设 `irohBinary` 或环境变量 `IROH_SERVE_BIN` 指向 `iroh-serve`。预编译 linux-amd64 在 `artifacts/iroh-serve/`，要求 GLIBC ≥ 2.29。
- **iroh 自动下载**：传输模式选 `iroh` / `mesh`（默认 iroh）保存时，若本机尚未安装 iroh-serve 就由服务端自动下载——平台下拉默认识别当前系统（5 种平台），三源竞速（AtomGit / Gitee / GitHub，实测 0.43s / 3.78s / GitHub 60s 超时）、三源 sha256 交叉验证一致才落盘到 `var/iroh/`，下载后 `resolveIrohBinary` 自动探测启用，无需手填路径。面板也保留手动下载按钮。单源 20s 超时、64MB 上限；失败只回固定码，不回显宿主路径。
- **全互联（默认，配了会合发现时）**：`transportMode: iroh`（默认）且会合发现已配（`rendezvousBackend: git` 有 Git 令牌，或 `http` 三项齐全）时，自动走 mesh 全互联：每台主机同时起一个 serve（公布 ticket）并从会合服务发现其他**所有**节点，为每个节点建一条 dial。任意两节点两两双向互连（A↔B、A↔C、B↔C），`meshPollMs` 控制发现间隔。此时 `irohRole` / `irohTicket` 都不用填——每台主机既是 server 也是 client。
- **静态 ticket 单连（无会合发现时）**：`transportMode: iroh`、`irohRole: serve` 或 `dial`、`irohTicket` 填对端 ticket，保留原 serve/dial 单连语义。`irohLocalPort` 可留 0。
- **relay**：`irohRelayMode: ap` 走 n0 亚太公共 relay（ticket 生成约 10s）；`custom` + `irohRelayUrl` 自建；留空用二进制默认。

两台 NAT 后主机互相知道分两层：**主机身份**由 hello 握手互报 `peerId/name/capabilities`，不依赖 IP；**ticket** 由 serve 端产生，经双方可达的会合机转交——会合机跑 `node host/rendezvous-server.js --port 44000 --networks '{"team-a":"同一个密钥"}'`，两端配相同的 `rendezvousUrl/rendezvousNetwork/rendezvousToken`，serve 端自动 announce、dial 端自动长轮询发现。`network` 是房间码、`token` 是密钥，二者一致才能看到彼此 ticket；生产环境给会合服务套 HTTPS 反代。

私有 Git 仓库当会合点（无需常驻服务）：设 `rendezvousBackend: git`、`gitPlatform`（gitee 默认 / atomgit / github）。`gitOwner` 不再手填——由 `GitRendezvousClient` 从令牌调平台 `/user` 端点反查 login（Gitee/AtomGit 用 query `access_token`，GitHub 用 Bearer）；`gitRepo` 固定 `federation-RENDEZVOUS`、不可修改。私仓不存在时自动创建。每台主机在 `tickets/<hostId>.json` 固定命名写自己的 ticket，`hostId` 留空时按硬件派生（`/etc/machine-id` → DMI UUID → MAC+hostname，SHA-256 前 12 位）。限流：dial 每 30s±20% 抖动、serve 心跳 120s（TTL 300s）、失败退避 30→60→120→300s、读 `X-RateLimit-Remaining` 与 `Retry-After`；两主机约 135 次/小时。

## 可靠性 / mesh / 加密

- **invoke 超时**：`config.timeoutMs`（默认 90000）驱动本机 pending 与本端入站执行器；`federation_dispatch` 的单次 `timeoutMs`（1000–3600000）随 `invoke` 帧发往对端并更新对端 `deadline.ms`（0.0.28 修复「仅本地等待」）。在途可用 `federation_extend {target, callId, extendMs}` 经 `invoke-extend` 帧续时（能力位 `extend-v1`，每次 ≤3600000ms、≤5 次、累计 ≤30 分钟）；`federation_status {followMs}` 可周期拉取进度时间线（`chunkCount`/`deadlineMs`/`remainingMs`）。旧 peer 忽略新字段，回落默认。
- **通用本机自举**（0.0.28）：`host/environment.js` 的 `bootstrapLocalEnvironment()` 按 `process.platform` 动态探测运行时与执行入口、缓存本机 `var/federation-env.json`、把提示注入 `fed-` 会话；`hello` 只报布尔 `bootstrapReady`，不固化主机名/盘符/路径/端口（宪法 §1.3）。
- **入站去重有界**：`seenInbound` 带 TTL 与上限（`seenInboundMax` 默认 4096）。
- **peer 心跳**：每 `heartbeatMs`（默认 30s）广播 hello，`peers()` 过滤 `peerTtlMs`（默认 90s）未刷新的节点。
- **mesh**：`transportMode: mesh` 或 `iroh` + 会合发现（默认）都走全互联：每个节点起 serve 并从会合发现其他节点动态建 dial，`meshPollMs` 控制发现间隔，适合任意节点数。
- **自动接管**：dial 端心跳探测目标掉线，经会合重新发现 ticket 重建隧道（serve 重启换 ticket 也能恢复）；`autoReconnect/peerDownMs/reconnectBackoffMs` 可调。
- **房间持久化**：`roomStoreDir` 填目录即 JSONL 落盘，`roomMaxLines` 上限。
- **端到端加密**：direct 模式两端填相同 `sharedSecret` 即启用 AES-256-GCM（`FED1.` 线格式，兼容明文）；iroh 隧道自带加密无需此项。

## 架构

早期联邦能力做在 `dsh-remote-bridge` 里（挂在 `/ws/mobile` 帧族）。本插件把它完整收拢为独立项目，静态 `inject: ['webServer', 'agentLoop']` 是仅有的硬依赖（都是 DSH 内核 baseline 服务，不是桥）。`host/executor.js` 建 agent 在 DSH 0.4.0 起走可选探测的 `ctx.agents.create({ sessionId, agentOptions, meta })`（返回 `{ agent, dispose }`，取 `agent`；`agents` 服务不进静态 inject，0.4.0-alpha.2 起 `ctx.agentLoop.create` 已移除）；0.3.x 没有 `ctx.agents` 时回落 `ctx.agentLoop.create(sessionId, agentOptions, meta)`。

| 层 | 文件 | 职责 |
|---|---|---|
| 装配 | `index.js` | apply：起 daemon/transport/executor，注册 REST + `systemPrompt.section`（成员清单）+ `federation_dispatch` 工具，`ctx.effect` 清理 |
| 执行器 | `host/executor.js` | 用 `ctx.agents.create`（0.4.x）/ `ctx.agentLoop.create`（0.3.x 回落）真跑 agent，不依赖任何桥设施 |
| 串行队列 | `host/target-queue.js` | 每 target 有界串行工厂，daemon 出站/入站共用，覆盖全部派活入口 |
| daemon | `host/daemon.js` | 状态机：hello/peers/invoke/room，入站去重 + 固定码 |
| 幂等键 | `host/idempotency.js` | 入站 invoke 的 `idempotencyKey` 去重，成功/失败都落表，JSONL 持久化（借鉴 ds-harness-remote，失败也落表） |
| 版本化能力位 | `host/capabilities.js` | `agent-v1`/`dispatch-guard-v1` 等 `<能力>-vN` 只增不撤，hello 上报 + 派活前协商，裸名兼容旧版 |
| 运行时权限 | `host/permission.js` | default/auto/full-access/bypass 四档，高危能力门禁；default 待审批超时默认拒绝（无人值守不挂起） |
| 环境画像 | `host/environment.js` | 采集 os/arch/language/runtime + 可用工具名（adb/hdc 等），hello 上报，隐私不采集 IP/令牌/路径 |
| 传输 | `host/local-transport.js` / `host/transport.js` | 真 TCP + NDJSON 编解码 |
| iroh 隧道 | `host/iroh-tunnel.js` / `host/iroh-transport.js` | iroh-serve 子进程 + ticket 配对 + 本地转发 |
| iroh 下载 | `host/iroh-download.js` | 平台→资产白名单映射、三源竞速、sha256 交叉校验、安全落盘 `var/iroh/` |
| 会合服务 | `host/rendezvous-server.js` / `host/rendezvous-client.js` | 第三方登记/查询，NAT 后自动交换 ticket |
| Git 会合 | `host/git-rendezvous.js` / `host/host-id.js` | 三平台私有仓库交换 + 硬件 ID 命名 + 自动建私仓 + 限流退避 |
| 派活历史 | `host/invoke-store.js` | JSONL 落盘/过滤/统计，出站与入站双向记录 |
| 安全审计 | `host/audit-log.js` | 拒绝/畸形帧/取消/超时事件落盘，不记凭据 |
| 文件传输 | `host/file-transfer.js` | file-* 帧分片/base64/sha256 校验/安全落盘/manifest |
| 面板 | `client.js` | React 插件页独立 tab（root scope）+ 状态胶囊两处 + `@` 联邦成员 source（引进 prompt / 拦截派活），同源 fetch |
| 命令行 | `cli.mjs` | status/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket |

## 验证状态（2026-12-21）

- **插件加载**：两个隔离实例（各自 DSH_HOME）加载成功，日志出现 `listening 127.0.0.1:43010/43011`、hello 双向握手、`bound socket to peer`、`daemon ready`；REST 路由注册无报错。
- **进程内 e2e**（`test/e2e.mjs`）：两 daemon + 真 TCP + stub agentLoop，`A 派活 → B agent 执行 → 文本回流` PASS。
- **真实 agent**：早期隔离实例用 `deepseek-official/deepseek-flash` 实测派活返回真实文本（`FED-AGENT-OK`）；迁移后以 stub 验证接线。
- **静态**：全部 JS `node --check` 通过；package.json 解析通过、`files` 与磁盘一致、无运行时 bridge 依赖。
- **能力增强**（`test/enhancements.mjs`）：取消 / SSE 流式 / 历史 / 批量 / 健康全部通过。
- **健壮性**（`test/hardening.mjs`）：审计 / ACL / 离线队列 / 诊断 / CLI 全部通过。
- **上下文与模型**（`test/context.mjs`）：会话续接 / 历史注入 / 运行时改默认 / 单次覆盖 / 诊断显示全部通过。
- **文件传输**（`test/file-transfer.mjs`）：分片 / 校验 / 落盘 / REST 读写删 / 取消 / ACL 全部通过。
- **设置面板**（`test/config-settings.mjs`）：配置端点白名单 / 非法值拒绝 / 密钥不回明文 / 自动来源只读展示 / configEditor 持久化 / client 只暴露必要字段全部通过。
- **未配置死锁回归**（issue IL4GLZ）：未配置 `peerId` 时 `/federation/config` 仍返回 200 + editable 字段、保存路由明确拒绝（而非 404），表单可从零配置；config 路由独立于 daemon 就绪，早退分支不再带走配置入口。
- **入口与状态胶囊槽位回归**（`test/entry-slot.mjs`）：真正加载 client 模块定义并调用 `apply`，断言注入三处——`plugins.tab` 完整面板（root scope、id `dsh-federation`）、`conversation.input.left` 输入框内精简胶囊（id `dsh-federation-status`，模型选择器之前）、`conversation.composer.dock` 输入框下方状态条原版胶囊（id `dsh-federation-status-bar`），label thunk 跟随 locale；静态断言旧胶囊外壳/popover 已移除。杜绝「新开会话没有联邦入口/看不到状态」。
- **owner 令牌反查**（`test/owner-from-token.mjs`）：mock fetch 断言 Gitee param / GitHub Bearer 两种反查、反查失败短路不回显令牌、显式 owner 跳过请求。`configured` 只看 token+repo，不依赖反查结果。
- **iroh 二进制下载**（`test/iroh-download.mjs`）：5 平台映射 / sha256 解析与文件名匹配 / 三源竞速（最快源胜出）/ 三源 sha 不一致拒绝（防投毒）/ 单源不可达降级 / 篡改与超限不落盘 / 下载后自动探测。真实网络实测 AtomGit 胜出（5.7MB，2s），落盘 sha256 与官方发布一致。
- **设置面板字段简化**（issue IL4H07）：去掉 Git 所有者手填、仓库名固定只读；各可设置项加用途说明与默认值 placeholder。`engines.dsh` 放宽为 `>=0.3.0-rc.1`（兼容 0.3.0-rc.1 起全系列，含 0.4.0-rc.1）。
- **默认值与节点策略**（issue IL4IK4 / `test/peer-policy.mjs`）：端口留空或 0 取默认 43010、白名单空数组放行所有 peer、黑名单优先拒绝、`config` 回显新增 `blockedPeers`；面板去掉手填 `name`（默认取 `peerId`），顶部加联机规则说明、每个字段带【每台唯一】/【两端一致】/【本机设置】/【本机凭据】标记。
- **成员引进 prompt + `@` 派活**（`test/member-environment.mjs`）：环境采集只含 os/arch/language/runtime + 工具名（不含 IP/路径/主机名）、hello 上报 env 存 peer 并暴露给 `/federation/peers`、`systemPrompt.section`（成员清单）+ `federation_dispatch` 工具注册、client 注册 `@` source（candidates/serialize/matchEnter 源码断言）。
- **inject 硬依赖回滚修复**（issue 本地留档，`test/member-environment.mjs` + `test/entry-slot.mjs`）：0.0.9 把非 baseline 的 `inputTriggers` 写进静态 inject，在 DSH 0.3.0-rc.3 上激活时服务未就绪而整包回滚到 0.0.7。改为 client `inject:['slots']` + `ctx.inject(['inputTriggers'], …)`、Host `ctx.inject(['systemPrompt','tools'], …)` 动态等待；断言静态 inject 不含 inputTriggers、不使用未声明 inject 的可选链。实测运行版本 0.3.0-rc.3、Client 服务目录无 inputTriggers（`cordis_inspect`）。
- **默认模型多选 + 回退**（`test/model-fallback.mjs`，issue 因 Gitee token 失效本地留档）：A 的 `create` 抛错 / `whenIdle` runtime-error / 空正文按 `modelChain` 顺序回退到 B；timeout / cancelled / 显式 sessionId 续接 / 单次 params 覆盖不回退；全失败回固定码、失败不 emit；`/federation/models` 按 provider 分组、缺席 `available=false` 降级；config 回显 modelChain + 白名单校验。模型目录走可选服务 `ctx.get('modelController')`（缺席降级 `llm`），不进静态 inject。数据源 `ModelCatalog.groups` 经 `cordis_inspect` 核对（0.3.0-rc.3）。0.0.17 追加同会话切换断言：运行时失败/空正文回退时 `create` 只 1 次、`agent.model.select()` 记录切换、全程 sessionId 一致；create 失败边界用同一 sessionId 重建；回执带 `sameSession: true` / `modelSwitches:[…]`。
- **派活会话 cwd 传参**（`test/cwd-meta.mjs`）：executor 给内核 `agentLoop.create` 的 `meta.cwd` 永远是明确字符串——显式 config.cwd > 宿主 `workingDirectory.defaultDirectory` > `process.cwd()` 兜底；三者都取不到也传空串而非 `undefined`，杜绝会话落 `_no-cwd` 分区导致 UI 按工作目录分区加载报 `session/not-found`（"内容发过来却看不到/不执行"错觉）。回归见 `test/cwd-meta.mjs`。
- **借鉴 ds-harness-remote 的治理与能力**（`test/idempotency.mjs` / `capabilities.mjs` / `permission.mjs` / `security-assertions.mjs` / `fallback-reason.mjs` / `integration-new.mjs`）：①幂等键 `IdempotencyStore` 成功/失败都落表、可持久化、重启可重放；②版本化能力位 `agent-v1` 等只增不撤，hello 上报 + 派活协商；③运行时权限四档 + 高危审批超时默认拒绝（无人值守不挂起）；④可证伪安全断言 9 条逐条认领；⑤回落可解释 `transportFallback={from,to,reason}` 固定码（离线回退到队列）；⑥真实 TCP 集成验证能力位协商/幂等重放/高危审批全链路。`test/integration-new.mjs` 证明 daemon 先起被拨方再起拨号方（反向会连不上）。
- **治理纪律**（借鉴 dsh-remote-bridge §2.5 / §5）：`package.json` 加 `check` script（node --check → npm test → npm pack --dry-run 三道门一条命令）；AGENTS.md 新增 §2.5 issue 先行、§5 对外表述三态对齐；`test/package-consistency.mjs` 加 TECHNICAL 双语口径一致性机检。
- **防自动续跑 + 回执绝对时间**（`test/receipt-time.mjs`，issue 本地留档，0.0.16）：①FED_GUARD 正文明禁 `create_goal`/`update_goal(resume)`/定时续跑 + 再派活；②执行层订阅 `goal/changed`，对派活会话（`fed-` 前缀）被 arm 的 goal 立即 `disarm`（`ctx.get('goals')` 安全取、事件 live agent + id 比较、本轮末兜底 disarm），掐断 `dsh-goal-round-driver` 自动续跑；③executor 成功/失败结果都带 `startedAt`/`endedAt`（ISO 8601）+ `startedAtText`/`endedAtText`（本地可读）+ `durationMs`，经 `invoke-done` 帧（成功在 `result`、失败在帧顶层）透传，`federation_dispatch` 工具 schema/render 与 REST 同步带。e2e 日志确认跨主机派活结果真实带绝对时间。
- **会话进度主动查询**（`test/status.mjs`，issue 本地留档，0.0.17）：牵涉 daemon 层 pull 帧 `invoke-status`/`invoke-status-resp`；核心断言是**对端 agent 卡死时 daemon 仍直接答进度**（绕开 agent 会话）、带 ISO 绝对时间 `startedAt` + `elapsedMs` 与最近 chunk 预览、callId 过滤、peer-not-found / timeout 降级、任务完成旁路表清空；能力位 `status-v1` 只增不撤。`federation_status` 工具 / REST `/federation/status` / CLI `progress` 三入口。
- **死循环隐患综合排查与修复**（issue 本地留档，0.0.18）：两名审查代理只读审计 + 逐条核实，修复 8 条可证伪问题。①显式 sessionId 绕过 `fed-` 守卫（`executor.js` 强制加前缀、工具守卫大小写不敏感 + fail-closed）→ 堵 A→B→A 回环；②inflight 幂等重复静默丢弃（`daemon.js` 改挂起等结算后重放 + close 唤醒）→ 切断重试饥饿环；③`degradedSelect` 未 disarm 旧 agent 的 armed goal（`executor.js` 置 null 前先 disarm）→ 掐断 goal-round-driver 续跑；④FED_GUARD 明禁派生子 agent（软约束）；⑤`federation_dispatch` 加 `idempotencyKey`；⑥幂等结算记录回放绝对时间；⑦重连固定 1s 改指数退避 250ms→30s；⑧修 `daemon.js` 的 `this.options.logger` 二次抛错 + `reliability.mjs` 假绿断言。回归 `test/loop-guard.mjs` / `retry-inflight.mjs` / `goal-guard-degraded.mjs` / `idempotency.mjs`。
- **彻底堵住派活绕过路径**（issue 本地留档，0.0.19）：用户引用 0.0.18「已知未覆盖」说「继续」。①跨节点 `via` 链：`invoke` 帧加 `via?: string[]`（只增不撤），入站发现含本机 id 即回 `loop-detected` 不执行，否则追加本机 id 传给 executor → `agent.federationVia` 供工具续传；`onEnvelope` 的 invoke 路由必须透传 `framed.via`。②子 agent 谱系守卫：订阅内核 `subagent/start`（`id`→`parentSessionId`）维护有界谱系图，工具守卫调纯函数 `isFederationDescendant(sessionId, header, parents)`（`host/loop-guard.js`）上溯至多 16 跳，命中 `fed-` 即拒；事件未到时以 `header.origin === 'subagent'` + `parentSession` 兜底，sid 缺失 fail-closed。回归 `test/loop-chain.mjs` / `test/loop-guard.mjs`（第三代子 agent / header 兜底 / fail-closed）。
- **派活约束按会话条件注入 system prompt**（issue 本地留档，0.0.21，`test/fed-guard-prompt.mjs`）：`FED_GUARD` 提到 `host/executor.js` 模块级导出，executor 与 `index.js` 共用单一文案；`federation-peers`（order 600）对派活会话返回空串，`federation-exec-guard`（order 590）对其返回 `FED_GUARD`，判定复用 `isFederationDescendant(session?.id, session?.header, subagentParents)`，覆盖派活根会话、多代子 agent 与 header 兜底，`session` 缺席 fail-closed；executor 首条 user message 前缀保留兜底，硬守卫不动。
- **派活约束同类矛盾全修**（issue 本地留档，0.0.21，`test/fed-contradictions.mjs`）：①派活 agent 的 `agent.ctx` 装作用域级硬守卫（`tools.restrict({deny: FED_DENIED_TOOLS})` + 同名 `systemPrompt.section` 屏蔽 `tool:goal`/`tool:schedule`/`tool:workflow`/`tool:ralph`/`tool:subagent`/`team:policy`，普通会话零影响）；②工具描述中性化；③`@成员` `matchEnter` 与 REST `/federation/invoke` 拦 `fed-` 并透传 `via`；④失败回执工具渲染补绝对时间；⑤`cordis.patch.yml` 默认对齐 `iroh`/`git`；⑥清理 `name`/「房间码」残留；⑦明确 `decide()` 为入站高危门禁、出站 `federation_file` 由路径白名单/体积/sha256 约束。
- **房间消息 list 统一读内存 + 落盘**（issue 本地留档，0.0.22，`test/room-list.mjs`）：`federation_room list` 原只读 `roomStore.read()`，`roomStoreDir` 留空时 `send` 成功却列不出；改为 `readRoomMessages()` 合并内存缓冲与落盘、按 `(roomId,peerId,sequence,time)` 去重排序，`/federation/room/rooms` 同步纳入内存房间。
- **后台派活 + 结果回收**（issue 本地留档，0.0.22，`test/background-dispatch.mjs`）：`federation_dispatch` 加 `wait?: boolean`，`wait:false` 立即返回 `{ok:true,status:'pending',callId}`；`invoke()` 后台结算后写入有界内存表 `asyncResults`（200 FIFO），新工具 `federation_result` 按 callId/最近列表取回；派活会话拒绝清单纳入 `federation_result`。
- **团队成员管理与任务板**（issue 本地留档，0.0.23 未发布，`test/team-management.mjs` + `test/team-ui-api.mjs`）：`federation_team` 角色画像落盘 `var/federation-team.json`（可配 `teamStoreDir`，有界 64，不跨主机同步）；`federation-peers` 注入角色/职责；`federation_tasks` 合并 `daemon.statusSnapshot()` 在途与 `asyncResults` 已完成，按 callId/peer/role/status 过滤；两工具加入派活会话拒绝清单。面板顶部「智能团队」可视化成员卡（角色/职责编辑）+ 任务板；输入框工具行与输入框下方状态条统一 `border-radius:999px` 胶囊样式，胶囊浮层带角色徽章与任务板；本机管理面新增 `/federation/team` 与 `/federation/tasks`。
- **全量**：`npm run check` 全绿、e2e 退出码 0（0.0.25 时点 46 套：audit-fixes / background-dispatch / bugfix-regressions / capabilities / config-settings / context / conversation-tools / cwd-meta / e2e / encryption / enhancements / entry-slot / fallback-reason / fed-contradictions / fed-guard-prompt / file-transfer / git-rendezvous / goal-guard-degraded / hardening / idempotency / integration-new / iroh / iroh-download / iroh-fullmesh / loop-chain / loop-guard / member-environment / mesh / model-fallback / owner-from-token / package-consistency / panel-ux / peer-policy / permission / receipt-time / reconnect / reliability / rendezvous / retry-inflight / room-list / room-store / security-assertions / settings-ui / status / team-management / team-ui-api；后续新增测例见下文各条，当前套数以 `test/*.mjs` 为准）。
- **联邦使用问题改良（2026-12-22，0.0.25）**：按实际协作踩坑修 4 类。①文件回传：`file-transfer.list()` 每项带绝对路径 `path`、manifest 按 name 去重（同名只留最新），`federation_file` render 显示路径/收到时间；②后台结果：`asyncResults` 结算时按 callId 落盘 `var/federation-results/<callId>.json`（可配 `resultStoreDir`、callId 安全字符集防注入），`federation_result` 加 `fullText` 参数、每项带 `resultPath`、render 去 `slice(0,200)` 改摘要+路径；③超时语义：`daemon.dispatch` 支持单次 `request.timeoutMs`（1000–3600000ms）覆盖 90s 全局，`federation_dispatch` 加 `timeoutMs` 参数透传并剔除污染 agent 参数，timeout 标 `status:'timeout-pending'`、peer-not-found 标 `peer-offline`（code 固定码不变），render 提示「勿直接重派」；④FED_GUARD 加「严格按任务范围执行、不做 prompt 外副作用」软约束，`federation_status` 描述补「agent 结束≠文件已到」。新增断言于 `test/file-transfer.mjs` / `test/background-dispatch.mjs` / `test/reliability.mjs` / `test/fed-contradictions.mjs`。`npm run check` 全绿（46 套 e2e + pack 门禁，77 处 PASS）。issue 本地留档 4 份（Gitee POST 返回 project or enterprise、token 缺 issues 写权限，未发 Gitee）。
- **第三批架构改进（2026-12-22，0.0.26）**：只增字段、不改 wire 语义。`federation_dispatch` 增 `attachments`（派前分片送达、帧内只带元数据、回执带 artifactRefs）、`acceptance`（结构化验收 JSON 解析）、`allowedEffects`（read-only 动态禁写类工具）；`federation_result` 可按 `idempotencyKey`/`sessionId` 检索落盘索引；每 target 串行队列 `createTargetQueue`（仅 dispatch 工具层，REST batch 并发不变）。协议与 typedef 见 `docs/DETAIL.md` / `host/transport.js` / `host/types.js`；回归 `test/third-batch.mjs`，`npm run check` 全绿（78 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-第三批架构改进-20261222.md`。
- **第二批工具能力补齐（2026-12-22，0.0.26）**：`federation_file` 新增只读 `read`（按安全文件名读已收 ≤64KB UTF-8 文本，返回 text，超限/非文本/不存在回固定码）；hello / peers 画像新增 `dshVersion`、`pluginVersion`、`permissionMode`、`fedDeniedTools`（只含版本号与工具名，不含路径/IP/令牌）；`federation_dispatch` 暴露可选 `sessionId` 透传 `params.sessionId` 复用内核续接能力。回归 `test/conversation-tools.mjs` / `test/member-environment.mjs` / `test/background-dispatch.mjs`，`npm run check` 全绿（77 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-第二批工具能力补齐-20261222.md`。
- **对照 win10 执行反馈修引导（2026-12-22，0.0.25）**：按 `fed-exec-feedback-win10.md`（dsh-win10 58 个 fed-* 会话）以工具描述修正当前仍存在的引导问题：`federation_file` 描述与 path 参数列出允许 roots（会话 cwd / 配置默认目录 / 文件接收目录），说明 Downloads/Desktop 等绝对路径需先复制进 cwd；`federation_dispatch` 描述加长任务用 `wait:false` + `federation_status` 轮询、派活前核对目标状态、避免同 target 并发（内核层新任务会 dispose 在途会话，插件不硬拒绝以保 batch `['B','B']` 语义）。纯文案，`npm run check` 全绿（77 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-win10反馈对照修复-20261222.md`。
- **全量可靠性修正（2026-12-22，0.0.27 未发布）**：按双方 5 次派活记录合并报告修 7 项核心缺陷。①HMR/卸载在途收尾 `reload-interrupted` 并落盘；②幂等/历史/结果表默认落盘 `var/`，所有派活含 `wait:true` 超时入结果表，`lateWatchers` + `invoke-reconcile` 补回迟到结算；③串行队列下移 daemon 入站层（REST batch 同 target 改串行，进度查询不排队，满队列 `busy`）；④会话自动续接与跨节点任务板（`invoke-results-query` 索引帧、`index.json` 重启回放）；⑤`acceptanceStrict` 严格验收；⑥`profile-write` 分级与 fail-closed 守卫；⑦`dispatch-v2`/`dispatch-v3` 能力门控与发起端时钟统一。新增 `host/target-queue.js`、4 个新帧（见 `docs/DETAIL.zh.md`）、`test/reliability-fixes.mjs`；`npm run check` 全绿。完整报告见工作区 `调查报告-dsh-federation全量缺陷与修正报告-20261222.md`。
- **0.0.28 上线后修订（2026-12-23 发布）**：按双端上线观察到的事实修三处：①`normalizeDispatcherClock` 把 `onLateResult` 与 `reconcile` 回填的对端时间换算到发起端时钟（对端时间保留 `remoteStartedAt`/`remoteEndedAt`）；②`allowGuardDegradation` 进入面板可编辑白名单，`/federation/diagnostics` 新增 `dispatchGuard` 守卫降级检查项；③幂等默认落盘由 `index.js` 装配层注入，daemon 自身默认纯内存，避免测试间固定 callId 跨用例重放污染。回归 `test/reliability-fixes.mjs` #8；`npm run check` 全绿（47 套 e2e + pack，91 处 PASS）；随 0.0.28 发布。
- **未验证**：REST 宿主鉴权是浏览器签名 cookie 流程，无浏览器控制，未用真实浏览器验证面板「设置」tab 的渲染与保存点击；如实标注，不用 mock 伪造。

- **0.0.29 安全加固与测试版去兼容（2026-12-23 发布）**：按双端安全审查报告修 H1 入站帧归属、H2 幂等键命名空间、H3 read-only 禁单与 M1/M2/M6/M7/M8 及低危项；随后按用户「测试版能改则改、不用向前兼容」移除全部兼容保留项：`FED2.` scrypt + 每帧 HKDF 密钥与每连接抗重放窗口、`fileAuthRequired` 默认 true、`full` 授权同样 fail-closed（`tools.restrict` → `tools.guard` 兜底）、`invoke-results-query` 按 owner 过滤。`npm run check` 全绿（50 套 e2e + pack，97 处 PASS）。`FED2.` 不向前兼容，双端须同步升级。issue 本地留档 `调查报告/issue-本地留档-20261223-compat-off.md`，完整报告见工作区 `调查报告-dsh-federation安全加固-20261223.md`。
- **0.0.30 复审残留 R1–R12 全量修复（2026-12-23）**：按 win10 独立复审修复 R1 ticket 异常路径脱敏、R2 profile-write 禁通用代码执行、R3 via 64 跳与 REST 链首、R4 全模式强制 authToken 与心跳重校验、R5 CI 一次性 header 凭据、R6/R7 会合服务回环/禁开放/Header+恒定时间、R8 同域重定向与路径回显、R9 同名不覆盖与落盘权限、R10 审计脱敏/二进制校验、R11 客户端引用转义、R12 测试动态探测。`npm run check` 全绿（50 套 e2e + pack，99 处 PASS）；issue 本地留档 `调查报告/issue-本地留档-20261223-r1-r12.md`，完整报告见工作区 `调查报告-dsh-federation-0.0.29安全复审-20261223.md`。
- **0.0.30 第三轮本地复审 H1/H2/M3–M6 修复（2026-12-23）**：H1 认证前不发送任何帧（含 authToken），握手改客户端先发带 token hello；H2 `profile-write` 禁单补 `bash`/`pwsh`/`shell`/`exec`/`str_replace_editor`；M3 REST `/federation/invoke` 从会话注册表取可信 via；M4 `IROH_SERVE_SHA256` 不匹配 fail-closed + logger 透出；M5 `resultStoreDir='none'` 禁用落盘并收紧既有文件权限；M6 `tools.restrict` 剔除 PTC 保留名 `run_code` 并叠加 `tools.guard` 双层硬守卫。`npm run check` 全绿（50 套 e2e + pack，102 处 PASS）；issue 本地留档 `调查报告/issue-本地留档-20261223-h1-m6.md`，完整报告见工作区 `调查报告-dsh-federation本地安全复审-20261223.md`。H1 改握手顺序，双端须同步升级。
- **0.0.30 派活硬守卫诊断与能力位前置协商（2026-12-23）**：`/federation/diagnostics` 的 `dispatchGuard` 改读常驻内存守卫状态并打印 `reason` 与内核 `restrict`/`guard` 探测结果，不再因 `auditLogDir` 留空假报 `ok`；hello 按内核探测只增宣告 `dispatch-guard-v1` 并支持动态重播，派活前 `dispatchGuardMissing` 前置拒绝 `unsupported-capability`；fail-closed 回执经 `invoke-done` 透传 `detail`。M9 默认 fail-closed 不变。新增 `test/dispatch-guard-diagnostics.mjs` 并更新 `test/capabilities.mjs` + `test/team-management.mjs`；`npm run check` 全绿（51 套 e2e + pack）。issue 本地留档 `调查报告/issue-本地留档-派活守卫诊断与能力协商-20261223.md`，完整报告见工作区 `dsh-Chat/reports/调查报告-联邦协同在线判定矛盾-20261223.md`。双端须同步升级。
- **0.0.31 私密会合 token 自动派生 authToken（2026-12-23）**：`host/crypto.js` 新增 `deriveAuthToken(source, scope)`（HKDF-SHA256 单向、64 hex），`index.js` 在显式 `authToken` 留空时按会合后端从 `gitToken`/`rendezvousToken` 派生，两端共享同一私密会合 token 即自动一致、免手填；显式优先，无私密仓 token 仍 fail-closed。诊断与配置只报 `authTokenSource` 类别不回显明文，`FED2.` 帧格式与 H1 握手不变。新增 `test/auth-token-derivation.mjs`；`npm run check` 全绿（52 套 e2e + pack）。issue 本地留档 `调查报告/issue-本地留档-私密会合token自动派生authToken-20261223.md`。双端须同步升级。
- **0.0.32 cordis 激活兼容修复（2026-12-23）**：`kernelGuardProbe` 改用 `try { ctx.get('tools') } catch {}` 安全探测，修 `ctx.tools?.restrict` 在未 inject 属性上抛 `cannot get property "tools" without inject` 导致插件无法激活的问题；`test/dispatch-guard-diagnostics.mjs` 补 cordis 式 ctx 回归。`npm run check` 全绿（52 套 e2e + pack）。双端须同步升级。
- **0.0.33 派活守卫探测自锁修复（2026-12-23 发布）**：宿主沙箱 `sandboxTools` 不暴露 `restrict`/`guard`，启动期探测误判导致两端不宣告 `dispatch-guard-v1` 且前置拒绝挡住首次派活；改由执行期 `agent.ctx.tools` 强制硬守卫，实测失败即撤回能力位并 fail-closed，`/federation/peers` 展示与 hello 对齐。`npm run check` EXIT=0（52 套 e2e + pack，113 处 PASS）。issue 本地留档 `调查报告/issue-本地留档-20261223-guard-probe-deadlock.md`。双端须同步升级。
- **安全审查加固（2026-12-23，0.0.28 追加）**：按双端安全审查报告修 H1 入站帧归属（reconcile/status/cancel 只认请求方结算与在途，越权固定码 `capability-forbidden` + 审计）、H2 幂等键按来源 peer 命名空间（sha256）、H3 read-only 禁单补齐通用代码执行工具，以及 M1 非回环强制 authToken/恒定时间比较/8s 握手超时、M2 via 不截断、M6 hello 画像净化、M7 ticket 日志脱敏、M8 blockedPeers 透传与低危 realpath/config 回显/loop-guard 64 跳。新增 `test/security-hardening-20261223.mjs`；`npm run check` 全绿。issue 本地留档 `调查报告/issue-本地留档-20261223.md`，完整报告见工作区 `调查报告-dsh-federation安全审查-20261223.md`。

- **0.0.36 适配 DSH 0.4.0（2026-12-29）**：`host/executor.js` 的 `createFedAgent` 在 0.4.0 起走 `ctx.agents.create({ sessionId, agentOptions, meta })`（动态探测 `ctx.get('agents', false)`，不进静态 inject），0.3.x 回落 `ctx.agentLoop.create(sessionId, agentOptions, meta)`；`autoResumeSession` 撞已存在会话时重建也走同一路径。静态 `inject` 保持 `['webServer', 'agentLoop']` 不变；`engines.dsh` 放宽为 `>=0.3.0-rc.1`（覆盖 0.3.x / 0.4.x）。现有测试替身仍 stub `agentLoop`，覆盖 0.3.x 回落路径；`npm run check` EXIT=0（全量 `test/*.mjs` e2e + pack）。issue 本地留档 `调查报告/issue-本地留档-20261229-compat-040.md`。

## 历史

最初版本是纯空壳（`apply()` 空），面板恒显示「运行时未接入」，用于走通「写插件→安装→渲染」链路。外观语言沿用至今：状态点照抄官方 `StateDot`（`data-state` + `currentColor` 6px 核心、`inset:20%`），颜色只用 `--dsw-alias-*` 白名单 token。

面板入口经历一次迁移：早期注入会话级 `conversation.composer.dock`（输入框下方胶囊 + popover），新会话声明重建时 entry 丢失；现改为 root scope 的 `plugins.tab` 独立 tab，四个分区直接铺开，不受会话切换影响。随后应「胶囊显示要有、最起码知道状态」的反馈补回状态胶囊；按用户要求现分两处显示：输入框工具行 `conversation.input.left`（模型选择器之前）放精简版（状态点 + 纯节点数，`dsh-federation-status`），输入框下方状态条 `conversation.composer.dock` 放原版（状态点 + 「联邦网络 · N 节点」，`dsh-federation-status-bar`）。两处均为 session scope 纯展示组件，新会话重建最多丢数字、不影响派活；完整面板入口不随会话切换丢失。
