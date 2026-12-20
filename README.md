# dsh-federation

联邦协同插件：**把多个 DSH 服务端拉进一个协同网络，互相派活、互相通信**。自包含，不依赖 `dsh-remote-bridge`。

## 功能

- **联邦 daemon**：hello 握手建 peer 注册表（身份用 peerId，不靠 IP）、点对点派活（invoke + 流式回执）、房间广播。
- **真实传输**：NDJSON over TCP，`allowedPeers` 白名单绑定身份，半包/粘包分帧、超长断开。
- **真实 agent 执行器**：对端派来的任务由本机 DSH agent（`ctx.agentLoop`）真正执行，提取 assistant 正文回流；失败只回固定码，不泄露宿主路径。
- **面板**：输入框下方紧凑胶囊显示 peer 数/状态，点开是 popover——peer 列表 + 派活输入 + 结果。同源 REST `/federation/peers`、`/federation/invoke`。
- **可靠性**：invoke 端到端超时、入站去重有界、peer 心跳与离线剔除；房间广播 REST + 面板标签。
- **多主机 mesh**：3+ 节点两两互联，自动发现/连接/摘除；serve 重启自动接管；房间消息落盘可回放；direct TCP 端到端加密。
- **派活增强**：任务取消（`invoke-cancel` 帧 + AbortSignal 传导）、流式派活 SSE（逐 chunk 推送）、批量派活、任务历史落盘可查、健康诊断一站式入口。面板支持实时流式文本与「取消」按钮。
- **健壮性**：安全审计日志（拒绝的 hello / 畸形帧 / 派活拒绝 / 取消 / 超时）、能力级 ACL、离线任务队列（上线自动 flush）、配置诊断端点、命令行工具 `cli.mjs`。
- **会话上下文与模型**：派活可带 `sessionId` 续接同会话、带 `context` 历史消息（有界注入）；默认模型可经 `POST /federation/model` 运行时调整，单次派活用 `params.model/provider/reasoningEffort` 覆盖。
- **跨主机文件传输**：`file-offer`/`file-chunk`/`file-done` 帧分块搬运字节，sha256 校验后落盘；REST 上传/列出/下载/删除，面板「文件」标签页。

## 配置

有两种方式，改完都会让插件重载（daemon 用新配置重建，无需重启内核）：

1. **面板设置（推荐）**：点开输入框下方的「联邦网络」胶囊 → 「设置」标签。只列出必须手填的项（节点 ID / 端口 / 绑定地址 / 传输模式 / 白名单 / 共享密钥 / 会合方式）。`hostId`、`gitToken`、`irohBinary`、`irohTicket`、默认模型这些能自动获取的项以只读方式展示来源，不进表单；密钥输入框是密码框、只回「是否已设置」不回明文，留空表示维持原值。保存经 DSH 的 `configEditor` 写回 profile patch。
2. **手写 patch**：在 DSH 的 `cordis.patch.yml` 里 override `federation-panel` 的 `config`：

```yaml
- id: federation-panel
  config:
    peerId: peer-a          # 本机唯一身份
    name: DSH-A
    listenPort: 43010       # 本机 TCP 监听
    allowedPeers: [peer-b]  # 允许的对端白名单（空 = 拒绝所有）
    dialHost: ''            # 主动拨号目标（一端配即可）
    dialPort: 0
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: low
    cwd: ''
    timeoutMs: 90000
    invokeStoreDir: ''      # 派活历史：填目录=JSONL 落盘；留空=仅内存
    invokeMaxLines: 1000    # 历史最多保留条数
    auditLogDir: ''         # 安全审计：填目录=落盘；留空=禁用
    queueOffline: false     # true=目标离线时入队，上线自动 flush
    peerCapabilities: {}    # 例：{ peer-b: [agent, echo], peer-c: [] }
    fileTransferDir: 'federation-files'  # 接收目录；空字符串=禁用（不用 /tmp）
    fileTransferMaxBytes: 8388608        # 单文件上限 8MB
    fileTransferChunkBytes: 24576        # 分片 24KB（base64 后 32KB，单帧 < 64KB）
```

`peerId` + `listenPort` 都填了才启用，否则面板显示「未启用」。两端各配不同 peerId/listenPort，`allowedPeers` 互列，一端填 `dialHost/dialPort` 主动拨号。

`transportMode` 三种取值：`direct`（默认，直连 TCP）、`iroh`（iroh-serve 隧道）、`mesh`（多节点两两互联）。鉴权统一用 `authToken`：`direct` 监听非回环时必填，`iroh` 必填。

## 集成 iroh（跨网段 NAT）

iroh-serve 是纯 TCP 隧道，只搬字节不碰联邦 NDJSON，所以 daemon / executor / `LocalTcpTransport` 都不用改，只换传输层。

1. 准备二进制：设 `irohBinary` 或环境变量 `IROH_SERVE_BIN` 指向 `iroh-serve`。本机实测可用的 native build 在 `../dsh-remote-bridge/iroh-serve/target/release/iroh-serve`；仓库 `artifacts/iroh-serve/` 里的预编译 linux-amd64 要求 GLIBC ≥ 2.29，本机 GLIBC 2.28 跑不起来，别拿它当默认。
2. **serve 端**：`transportMode: iroh`、`irohRole: serve`、`peerId`、`listenPort`、`allowedPeers`、`authToken`。启动后从同源 REST `GET /federation/iroh-ticket` 取 `ticket`，或看插件日志里的 `ticket ready`。
3. **dial 端**：`transportMode: iroh`、`irohRole: dial`、`irohTicket` 填上面那条 ticket、`allowedPeers`/`authToken` 与 serve 端一致、`irohLocalPort` 可留 0（自动选空闲端口）。
4. 可选 `irohRelayMode: ap` 走 n0 亚太公共 relay（实测 ticket 生成约 10s）；`custom` + `irohRelayUrl` 用自建 relay；留空用二进制默认（同机/同网段直连最快）。

验证：`IROH_SERVE_BIN=<路径> node test/iroh.mjs`——两个真实 daemon 经 iroh 隧道 + token 鉴权完成派活闭环。iroh 隧道本身提供端到端加密；`authToken` 仍保留，用于联邦层的 peerId 身份绑定。

### 两台主机怎么互相知道 / ticket 怎么互相知道

分两层，别混为一谈：

1. **主机身份互相知道**：连上之后由联邦层 hello 握手完成——双方互报 `peerId / name / capabilities`，谁也不依赖 IP。配置上只要 `allowedPeers` 互列对方 peerId 即可。
2. **ticket 互相知道**：ticket 由 serve 端产生，但 serve 端在 NAT 后没有入站地址，dial 端访问不到它的 REST。所以要有一台**双方都能主动连到的会合机**来转交：

```bash
# 会合机（公网 VPS 或双方可达的跳板机）上：
node host/rendezvous-server.js --port 44000 --networks '{"team-a":"同一个密钥"}'
```

两端配置相同的 `rendezvousUrl / rendezvousNetwork / rendezvousToken`：

- **serve 端**：`irohRole: serve`，拿到 ticket 后自动 `announce` 到会合服务，并按 TTL/2 心跳续约；`irohTicket` 不用填。
- **dial 端**：`irohRole: dial`，`irohTicket` **留空**，启动时自动长轮询会合服务、发现对端 ticket 后 dial。

`network` 是房间码、`token` 是密钥，二者都一致才能看到彼此的 ticket；ticket 拿到即可 dial，生产环境给会合服务套 HTTPS 反代，不要把 token / ticket 贴进公开文本。

验证：`node test/rendezvous.mjs`——起会合服务 + 两 daemon，dial 端不填静态 ticket，靠自动发现完成派活闭环。

### 用私有 Git 仓库当会合点（无需常驻服务）

三平台都支持，且都支持**密钥登录 + 自动建私仓**：

| 平台 | `gitPlatform` | API 基址 | token 来源 |
|---|---|---|---|
| Gitee | `gitee`（默认） | `gitee.com/api/v5` | `GITEE_TOKEN` / `gitToken` / dsh-git tokens.conf |
| AtomGit | `atomgit` | `atomgit.com/api/v5` | `ATOMGIT_TOKEN` / 同上 |
| GitHub | `github` | `api.github.com` | `GITHUB_TOKEN` / 同上 |

设置 `rendezvousBackend: git`、`gitPlatform`、`gitOwner`、`gitRepo`（默认 `federation-RENDEZVOUS`）。
`gitOwner/repo` 指向的私有仓库**不存在时会自动创建**（`private: true`），无需手工建仓。

每台主机在 `tickets/<hostId>.json` 固定命名一个文件写自己的 ticket；`hostId` 留空时按硬件派生
（`/etc/machine-id` → DMI UUID → MAC+hostname，SHA-256 前 12 位），重启、换 IP 都不变。

**限流策略（已实现）**：

- dial 发现：每 30s 拉一次目录，加 ±20% 抖动（24~36s），拿到 ticket 即停；
- serve 心跳：每 120s 写一次，ticket 未变且未到心跳点则跳过写（TTL 300s，留 2.5 倍余量）；
- 失败指数退避 30→60→120→300s（上限 300s），同样加抖动；
- 读 `X-RateLimit-Remaining`，低于 50 时把间隔翻倍；遇 403/429 + `Retry-After` 按头等待；
- 典型负载：两主机约 135 次/小时，远低于三平台认证用户的 5000 次/小时配额。

验证：`node test/git-rendezvous.mjs`（用真实私有仓库，覆盖命名/登记/发现/TTL/清理）。

## 可靠性与房间广播

- **invoke 超时**：`config.timeoutMs`（默认 90000）同时驱动执行器（`whenIdle` 超时返回 `timeout` 码）与 daemon 的 pending（收到 done 前定时 resolve `timeout`），对端卡住/崩溃不再让面板永久「执行中…」。
- **入站去重有界**：`seenInbound` 从无界 Set 改为带 TTL 与上限的 Map（`seenInboundMax` 默认 4096），长跑进程内存不再无限增长。
- **peer 心跳**：daemon 每 `heartbeatMs`（默认 30s）广播 hello，任意合法帧刷新 `lastSeen`；`peers()` 过滤 `peerTtlMs`（默认 90s）未刷新的节点，离线节点自动摘除。
- **房间广播**：`POST /federation/room/send`（`roomId`/`text`/可选 `target`）、`GET /federation/room/messages`；面板「房间」标签可广播/单发并查看消息（环形缓冲 200 条）。

验证：`node test/reliability.mjs`——超时/去重/有界/心跳/房间广播全部通过。

## 多主机 mesh / 自动接管 / 持久化 / 加密

- **mesh（`transportMode: mesh`）**：每个节点都起 serve 并从会合服务发现其他所有节点、动态建 dial；`meshPollMs` 控制发现间隔。适合 3 台以上两两互联。验证：`node test/mesh.mjs`（3 节点两两互联 + 三向派活）。
- **自动接管**：dial 端靠 daemon 心跳探测目标掉线，经会合服务重新发现新 ticket 并重建隧道（serve 重启换 ticket 也能恢复）。`autoReconnect/peerDownMs/reconnectBackoffMs` 可调。验证：`node test/reconnect.mjs`。
- **房间持久化**：`roomStoreDir` 填目录即 JSONL 落盘（`roomMaxLines` 上限）；`GET /federation/room/messages?replay=1` 回放、`GET /federation/room/rooms` 列房间。验证：`node test/room-store.mjs`。
- **端到端加密**：direct 模式两端填相同 `sharedSecret` 即启用 AES-256-GCM（`FED1.` 线格式，兼容明文）；iroh 隧道自带加密无需此项。验证：`node test/encryption.mjs`。

## 派活增强：取消 / 流式 / 历史 / 批量 / 健康

所有接口同源，路径前缀 `/federation/`。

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

- **取消语义**：发起方本地 pending 立即 resolve 成 `{ok:false, code:'cancelled'}`，同时发 `invoke-cancel` 帧；对端 daemon 用 `AbortController` 中止执行器（执行器支持 `signal`，会尽快返回 `cancelled` 并尝试中止底层 agent），取消后不再回传 chunk。重复取消返回 404。
- **流式语义**：`start` 事件给出真实 `callId`，面板据此调 cancel；每个 `chunk` 是 `text`，`done` 带 `{ok, code?, text, callId}`。取消时 `done.code='cancelled'`。
- **历史语义**：出站与入站都记（`callId/direction/target/capability/startedAt/endedAt/durationMs/status/code/prompt/text`），prompt 截 500 字、text 截 2000 字，避免膨胀；`invokeStoreDir` 留空则历史仅本次进程内不落盘。

验证：`node test/enhancements.mjs`——daemon 取消传导、历史落盘/过滤/统计/重启可读、SSE 逐 chunk、批量聚合、REST 取消、健康诊断全部通过。

## 健壮性：审计 / ACL / 离线队列 / 诊断 / CLI

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/federation/audit?limit=&event=&peer=` | 安全审计事件（最新在前）+ 按事件统计 |
| GET | `/federation/diagnostics` | 配置逐项体检，每项 `ok/warn/error` + 修复建议，返回 `healthy/errors/warnings` |

- **安全审计**：`auditLogDir` 填目录即 JSONL 落盘，记录 `hello-bad-token`、`hello-unlisted`、`frame-invalid`、`cipher-reject`、`invoke-denied-peer`、`invoke-denied-capability`、`invoke-cancelled`、`invoke-timeout`。只记事件与事实，不记令牌/密钥/prompt 全文。
- **能力级 ACL**：`peerCapabilities` 按 peerId 限制可派能力。未列出的 peer 不限制（向后兼容），显式空数组拒绝全部；出站与入站双向执法，拒绝都落审计。
- **离线队列**：`queueOffline: true` 时，目标 peer 不在线的派活不直接失败，而是入队并保持 promise 挂起；对端上线发 hello 时自动 flush，超时则收敛成 `{ok:false, code:'timeout', queued:true}`。取消也支持（`queued` 来源单独审计）。
- **CLI**：`node cli.mjs [--base http://HOST:PORT] <command>`，支持 `status/peers/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/ticket`。`--base` 默认读 `DSH_BASE` 环境变量，再退回 `http://127.0.0.1:3090`。

验证：`node test/hardening.mjs`——审计写入/过滤/重启可读、传输层拒绝记录、ACL 双向拒绝、离线 flush 与超时、诊断健康与错误、CLI 子进程调用全部通过。

## 会话上下文与默认模型

派活 `params` 支持：

- `sessionId`：复用同一个 agent session（安全字符集 `[A-Za-z0-9_-]{1,128}`，非法值退化为新 UUID），让内核侧多轮历史生效；
- `context`：显式历史消息数组（`string` 或 `{role,text|content}`），最多保留最后 20 条、单条截 2000 字、总量截 16000 字，拼成「以下是之前的对话上下文…当前任务…」注入本次消息；
- `model` / `provider` / `reasoningEffort`：单次覆盖，不改全局默认。

模型默认来自配置 `provider/model/reasoningEffort`（留空用宿主默认），可运行时调整：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/federation/model` | 查看当前默认模型 |
| POST | `/federation/model` | `{provider?, model?, reasoningEffort?}` 调整默认，无需重载插件 |

派活结果（含 SSE `done` 帧）回带 `sessionId/model/provider/reasoningEffort/contextChars/resumed`，面板结果区显示会话 ID 与模型名。诊断端点 `/federation/diagnostics` 的 `defaultModel` 检查项显示当前默认。

验证：`node test/context.mjs`——上下文助手上限/角色、executor 续接与覆盖、REST 运行时改默认与单次覆盖、诊断显示全部通过。

## 跨主机文件/附件传输

不新开端口，直接复用联邦传输层的 `file-*` 帧：发送端 `file-offer`（文件名/大小/sha256/分片数）→ 若干 `file-chunk`（base64，24KB 原始/片）→ 接收端收齐校验 sha256 后落盘 → 回 `file-done`。`file-cancel` 可取消在途传输。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/federation/file/send` | `{target, path}` 读本机文件发送（大文件走这条）；或 `{target, name, content}` 传 base64 小内容（请求体上限 64KB） |
| GET | `/federation/file/list` | 收到的文件列表（名字/大小/sha256/来源/时间），来源元数据写 `manifest.json`，重启可读 |
| GET | `/federation/file/download?name=` | 下载收到的文件（二进制） |
| POST | `/federation/file/cancel` | `{transferId}` 取消在途传输 |
| POST | `/federation/file/remove` | `{name}` 删除收到的文件及其 manifest 记录 |

- **安全**：文件名拒绝任何路径分隔符与 `..`（含中文名允许），单文件上限 8MB（可配），分片保证单帧 < 64KB，接收端只认 offer 绑定的来源 peer，manifest 有界 200 条；失败只回固定码（`invalid-params` / `payload-too-large` / `checksum-mismatch` / `timeout` / `cancelled` / `runtime-error`），不回显宿主路径。
- **面板**：胶囊 popover 新增「文件」标签页——选目标节点、填本机文件路径发送，下面列出收到的文件（下载/删除）。
- **CLI**：`node cli.mjs file list` / `file send TARGET PATH` / `file remove NAME`。

验证：`node test/file-transfer.mjs`——文件名安全/分片、校验失败/超限/取消、两 daemon 经 TCP 端到端发送 >24KB 文件、REST 读写删、诊断与 ACL 全部通过。

## 架构（为什么自包含）

早期联邦能力曾做在 `dsh-remote-bridge` 里（挂在 `/ws/mobile` 帧族上）。本插件把它完整收拢到独立项目：

| 层 | 文件 | 职责 |
|---|---|---|
| 装配 | `index.js` | apply：起 daemon/transport/executor，注册 REST，`ctx.effect` 清理 |
| 执行器 | `host/executor.js` | 用 `ctx.agentLoop` 真跑 agent，不依赖任何桥设施 |
| daemon | `host/daemon.js` | 状态机：hello/peers/invoke/room，入站去重 + 固定码 |
| 传输 | `host/local-transport.js` / `host/transport.js` | 真 TCP + NDJSON 编解码 |
| iroh 隧道 | `host/iroh-tunnel.js` / `host/iroh-transport.js` | iroh-serve 子进程 + ticket 配对 + 本地转发 |
| 会合服务 | `host/rendezvous-server.js` / `host/rendezvous-client.js` | 第三方登记/查询，NAT 后自动交换 ticket |
| Git 会合 | `host/git-rendezvous.js` / `host/host-id.js` | 三平台私有仓库交换 + 硬件 ID 命名 + 自动建私仓 + 限流退避 |
| 派活历史 | `host/invoke-store.js` | JSONL 落盘/过滤/统计，出站与入站双向记录 |
| 安全审计 | `host/audit-log.js` | 拒绝/畸形帧/取消/超时事件落盘，不记凭据 |
| 文件传输 | `host/file-transfer.js` | file-* 帧分片/base64/sha256 校验/安全落盘/manifest |
| 面板 | `client.js` | React 胶囊 + popover，同源 fetch |
| 命令行 | `cli.mjs` | status/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket |

`inject: ['webServer', 'agentLoop']` 是仅有的宿主依赖，两者都是 DSH 内核服务，不是桥。

## 验证状态（2026-12-20）

- **插件加载**：两个隔离实例（各自 DSH_HOME）加载本插件成功——日志出现 `listening 127.0.0.1:43010/43011`、hello 双向握手、`bound socket to peer`、`daemon ready`；REST 路由注册无报错。
- **进程内 e2e**（`test/e2e.mjs`）：两 daemon + 真 TCP + stub agentLoop，`A 派活 → B agent 执行 → 文本回流` PASS，chunk 与最终 text 一致。
- **真实 agent**：早期在隔离实例里用 `deepseek-official/deepseek-flash` 实测派活返回真实文本（`FED-AGENT-OK`）；本插件的 executor 用同一套 agentLoop 链路，逻辑一致（迁移后以 stub 验证接线）。
- **静态**：全部 JS `node --check` 通过；package.json 解析通过、`files` 与磁盘一致、无运行时 bridge 依赖。
- **能力增强**（`test/enhancements.mjs`）：取消 / SSE 流式 / 历史 / 批量 / 健康全部通过；两实例经真实 TCP 互联，10 套 e2e 全绿且干净退出。
- **健壮性**（`test/hardening.mjs`）：审计 / ACL / 离线队列 / 诊断 / CLI 全部通过；11 套 e2e 全绿且干净退出（EXIT=0）。
- **上下文与模型**（`test/context.mjs`）：会话续接 / 历史注入 / 运行时改默认 / 单次覆盖 / 诊断显示全部通过。
- **文件传输**（`test/file-transfer.mjs`）：分片 / 校验 / 落盘 / REST 读写删 / 取消 / ACL 全部通过。
- **设置面板**（`test/config-settings.mjs`）：配置端点白名单 / 非法值拒绝 / 密钥不回明文 / 自动来源只读展示 / configEditor 持久化 / client 只暴露必要字段，全部通过。
- **未验证**：REST 的宿主鉴权是浏览器签名 cookie 流程，无浏览器控制，未用真实浏览器验证面板「设置」tab 的渲染与保存点击；如实标注，不用 mock 伪造。

## 历史（v0.2.0 骨架）

最初版本是纯空壳（`apply()` 空），面板恒显示「运行时未接入」，用于走通「写插件→安装→渲染」链路。外观语言沿用至今：状态点照抄官方 `StateDot`（`data-state` + `currentColor` 6px 核心、`inset:20%`），胶囊尺寸对齐 `ConnectionIndicator`（28px/12px/500/18px/160ms），颜色只用 `--dsw-alias-*` 白名单 token。

## 许可

代码原创，图标与预览图为原创 SVG。
