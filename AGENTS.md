# AGENTS.md — dsh-federation 工程宪法

> 本文件是每次会话**必然读到**的约定。规矩写在这里，不靠记忆、不靠口头。
> 与姊妹仓库 `dsh-remote-bridge` / `dsh-Chat` 同源同制度，但按本项目（DSH 服务端插件 / 纯 JS / 自包含）裁剪。
> **体积纪律**：只写命令、契约、触发词与一两行铁律；「说不清、要摆证据」的内容进 `docs/`，这里只留指针。
> **README 只写给人看的快速上手，篇幅要短**；配置字段全表、REST 端点、架构、验证状态、跨网段细节等机器向内容放 `docs/TECHNICAL.md` / `docs/TECHNICAL.en.md`（改能力同步这两份 + `docs/DETAIL*.md`，别堆回 README）。

---

## 0. 一分钟上手

| 我想… | 先读 |
|---|---|
| 知道现在到哪了 | `docs/TECHNICAL.md` §验证状态 |
| 知道某文件/目录干什么 | §3 分层与边界 |
| 加新能力 / 改协议面 | **先读 §1.1**：新能力优先走帧，REST 管理面只减不增 |
| 改 wire 帧 | 先改 `docs/DETAIL.md` + `docs/DETAIL.zh.md` + 对应测试，再改实现 |
| 改代码前避坑 | §6 坑位索引（名字 = 触发词 = 锚点） |
| 发版 | §5 |
| 某功能「一直不工作」 | 先跑 `node test/<name>.mjs`，再看 §6 |

> **文档目录是开发事实来源**。聊天记录可以帮助讨论，但不得替代这里的状态与契约。
> 调查报告一律写到**仓库内** `调查报告/` 子目录（文件名 `调查报告-<主题>-<YYYYMMDD>.md`），该目录已在 `.gitignore` 忽略、不入库；不散落到工作区根或其它地方。

---

## 1. 本项目是什么（一句话与边界）

- **定位**：一个**自包含**的 DSH 插件，让多台 DSH 服务端互相派活、互相通信、互传文件。
- **自包含的含义**：直接走 Cordis 宿主服务（`ctx.agents` / `ctx.agentLoop` 兼容 / `ctx.webServer` / `ctx.effect`），**不依赖 `dsh-remote-bridge` 的任何设施**——这是本插件能独立加载的关键。
- **组成**：联邦 daemon（TCP + iroh/mesh/Git ticket 发现）、真实 agent 执行器、Web 面板、CLI、安全审计、跨主机文件传输。
- **不做什么**：不跑内核、不做移动端 UI、不替代 `dsh-remote-bridge`；WebUI 面板是桌面端设置入口，不与 `dsh-web-mobile` 竞争。
- **版本口径**：插件从 `0.0.1` 起发布；`engines.dsh` 是内核版本要求，与插件版本无关（当前 `>=0.3.0-rc.1`，从 0.3.0-rc.1 起兼容，覆盖 0.3.x / 0.4.x 正式版与 rc）。

### 1.1 两个协议面：帧优先，REST 只减不增

| 面 | 长什么样 | 状态 |
|---|---|---|
| **联邦帧（新）** | `host/transport.js` 的 `FedEnvelope`；`invoke-*` / `file-*` / `room-*` / `hello` 等 | **首选；新能力的落点** |
| **REST 管理面** | `/federation/*`（`index.js` 注册） | 只做本机管理、诊断、历史查询；能换成帧的按三步弃用 |

**铁律**：
1. 新增跨主机能力先走帧（复用 `host/transport.js` + `host/daemon.js` 路由），不要只加 REST。
2. REST 只减不增。能换成帧的端点必须先在 `docs/DETAIL.md` + `docs/DETAIL.zh.md` 写替代帧与最早移除版本，再在 `CHANGELOG` 记一句。
3. 换不掉的登记为例外：浏览器直连下载、需要 HTTP 语义的端点、管理面 `/federation/*`。例外清单写在 `docs/DETAIL.zh.md`。
4. 失败只回固定码（`FedFailureCode` / `invalid-params` / `payload-too-large` / `checksum-mismatch` / `timeout` / `cancelled` / `runtime-error`），**绝不回显宿主绝对路径**。

### 1.2 跨主机配置设计原则（2026-12-20 用户定，宪法级）

用户原话：「能默认的必须默认 ，需要一致的必须一致 ，不一致的必须不一致 、但要有唯一性， 要考虑人类 阅读理解」。

- **能默认的必须默认**：端口、传输模式、会合方式、名单等一律有默认值或留空语义；重复字段（如 `name` 与 `peerId`）只留一个并给默认，不要求填两个。
- **需要一致的必须一致**：互相通信的两端，共享密钥、传输模式、会合方式、房间码/网络、Git 平台与仓库必须对齐。
- **不一致的必须不一致、但要有唯一性**：`peerId` 每台主机唯一；同机多实例端口各自不同。
- **要考虑人类阅读理解**：面板顶部写整段联机规则，每个字段说明前带【每台唯一】/【两端一致】/【本机设置】/【本机凭据】标记，不让人靠猜；文档（TECHNICAL 中英 / DETAIL 中英）同口径。

新配置字段设计一律先按此分类，违反此条等于「让用户靠猜配置」。

### 1.3 跨 OS 环境通用性（2026-12-23 用户定，宪法级）

用户原话：「插件可能安装到各种os 环境 ，环境存在各种未知不明情况，非必要 路径，工具 切勿固定场景」。

- **非必要不固化**：不在代码、配置、提示、测试里写死具体主机名、盘符、安装目录、固定端口、特定 OS 的工具绝对路径或预设某个 peer 的环境。
- **优先动态探测 + 协商**：运行时用 `process.platform`、可用工具探测、能力位协商、本机缓存与默认配置决定行为；未知环境走降级路径，不崩、不空转。
- **路径不出本机**：本机自举产生的路径类信息只留本机 `var/` 与本机会话提示，绝不进 `hello` / `invoke-done` / 回执正文 / 公开文本（与 §5 隐私、§6「成员简报只记名字不记路径」同源）。
- **测试同样适用**：端口用 `listenPort: 0` 动态分配、目录用临时目录，避免固定端口/路径在未知环境 EADDRINUSE 或找不到文件。
- 判据：平台分支必需的通用 API 名（如 `where`/`which`、`HKCU\Environment`）属动态探测手段，不算场景固化；一旦出现某台机器专属的路径/端口/主机名即为违规。

---

## 2. 命令（本地唯一可信口径）

```sh
node test/<name>.mjs            # 单套 e2e（17 套）
for t in test/*.mjs; do node "$t" || break; done   # 全量回归
node --check <file>             # 语法检查（JS 无 typecheck，build 不查类型）
npm pack --dry-run              # 发布前门禁：确认 files 覆盖 CLI/新模块
npm publish                     # 发版（需用户明确同意）
```

**铁律**：
- **提交前跑全量 e2e**，不是单套。17 套全绿且退出码 0 才算过。
- **提交前跑 `npm run check`**（三道门一条命令）：`node --check` 全量 JS → 全量 e2e（`npm test`）→ `npm pack --dry-run`，任一红即停；别再靠手写「17 套」数套数（test/*.mjs 会增长）。
- 真机行为仍人工确认（面板渲染、两台主机公网 NAT 连通）；`npm run check` 全绿 ≠ 用户吃到了（见 §5 三态）。
- **发版前必须 `npm pack --dry-run`**，确认 `cli.mjs` 与 `host/*.js` 等新文件在包内；漏一个就是「装包后功能不可用」。
- 产物用 `npm pack`，**不用 `pnpm pack`**——本地产物与 npm 上那份的 shasum/integrity 必须一致。
- 仓库无 `pnpm check`；`node --check` + e2e + `npm pack --dry-run` 就是三道门。
- **禁止往 `/tmp` 写文件**（用户铁律）。落盘默认工作区 `federation-files` / `var/`。

### 2.5 开工口径：先取证 → 再 issue → 再动手（借鉴 dsh-remote-bridge §2.5）

**改 bug、加新功能之前，先在仓库开一条 issue，然后再写代码。**

**铁律：没有新证据，不许改代码、不许发新版本。** 取证是开工第一步，先于 issue：

1. 先拿真实运行态证据：复现命令/日志、失败回执全文、对端诊断页、真实入口或真机现象；区分「观察到」「推断」「未验证」，禁止把推断写成结论。
2. 跨主机问题必须取到**接活端**的证据（`/federation/diagnostics` 完整文案、真实异常原因），不能只看派活端的固定码就改守卫逻辑。
3. 取证脚本/替身本身也要验证：如果报错可能来自自建 harness 而非真实内核，先排除假证据再据此改代码（见 §6「没取证就改守卫 = 盲发版本」）。
4. 同一问题连发两版仍未解决时，停止发版、回到取证；拿到能证伪根因的新证据后才允许下一版。

- issue 里写清四件事：①现象或需求；②影响面（动的是联邦帧 / REST 管理面 / 传输 / 鉴权 / 文件 / 面板哪一处，影响谁）；③打算怎么做；④怎么验（跑哪几套 `test/*.mjs`、真机怎么确认）。**不给方案的 issue 不算数**——它是给自己看的工单，不是祈使句。
- 可豁免：纯文档订正、纯格式调整、单行注释级修复。判据是**这次改动会不会改变用户可见行为或对外契约**（帧格式、配置字段、文件传输、面板呈现、REST 端点），会才需要 issue。
- 提交信息带 issue 编号（沿用本仓 Gitee 号如 `IL4IK4`），让「为什么改这行」能从 `git blame` 走到动机。
- 关闭 issue 时贴验证结果：跑了哪几套 e2e、退出码、真机看到什么。**「已修」不是证据。**
- 本仓单人为主：首选复用 Gitee issue（CHANGELOG 已有先例、永久可回查）；非契约级小改动可用本地留档（`调查报告/issue-本地留档-*`，但该目录 gitignore、跨机器断链，动帧/传输/鉴权/文件/面板必须回 Gitee）。不设 issue 模板与机检（单人仓形式主义）。

---

## 3. 分层与边界

```
index.js                 ← 插件入口：配置、REST 管理面、diagnostics、panel inject
client.js                ← Web 面板（React 插件页独立 tab，root scope），同源 fetch
cli.mjs                  ← 命令行：status/health/.../model/file/ticket
host/
  daemon.js              ← 联邦状态机：peer 管理、invoke 路由、帧分发
  transport.js           ← 传输层：TCP/WS 帧封装与 FedEnvelope typedef
  executor.js            ← 真实 agent 执行器：session 续接、上下文注入、模型覆盖
  file-transfer.js       ← 文件传输：分片/base64/sha256/安全落盘/manifest
  audit-log.js           ← 安全审计：拒绝/畸形帧/取消/超时落盘
  ...                    ← 其它适配层（iroh / mesh / git ticket / rendezvous）
locale/*.json            ← 国际化文案
docs/DETAIL.md / .zh.md  ← 协议与实现细节（改 wire 必须同步）
docs/TECHNICAL.md / .en.md ← 机器向技术参考：配置字段/REST 全表/架构/验证状态/跨网段
调查报告/               ← 调研报告（gitignore，不入库）
test/*.mjs               ← e2e（17 套）
```

**铁律**：
- `host/daemon.js` 是路由层不是业务层；字节细节放 `host/file-transfer.js` 这类专门模块，别往 daemon 里堆。
- 改 wire schema 必须同步 `docs/DETAIL.md` + `docs/DETAIL.zh.md` + 对应测试 + `host/transport.js` typedef，四处一起。
- 新增 `host/*.js` 或 `test/*.mjs` 必须同步 `docs/TECHNICAL.md` / `docs/TECHNICAL.en.md` 的架构表与验证状态；README 保持精简，只链接过去。

---

## 4. 测试纪律

| 层 | 命令 | 说明 |
|---|---|---|
| 语法 | `node --check <file>` | 改动过的 JS 必跑 |
| 单元/e2e | `node test/*.mjs` | 17 套；`context` / `file-transfer` / `entry-slot` 是新能力的核心回归 |
| 打包 | `npm pack --dry-run` | 发布前最后一道闸 |
| 真机 | 人工 | **单测绿 ≠ 行为对**；面板渲染、两台物理主机经公网 NAT 连通必须真机确认 |

**铁律**：
- 修 bug 必须带回归用例；不许为凑数加空断言。
- `test/` 里启动的 daemon 必须能干净退出（dispose 全 effect/timer/socket）；残留进程导致 CI 假绿。
- **改桥必测安全**：动传输/文件/鉴权任何判据，必须确认「文件名安全 / 体积上限 / sha256 校验 / 失败不回显路径 / 取消即时生效」仍有断言。
- 安全性质必须写成可证伪的断言并有测试认领，不许写「已具备」而实际没有判据。

---

## 5. 发版纪律

- 版本从 `0.0.1` 开始；语义化版本 `v0.0.1` tag 与 npm 版本号**同批**。
- 顺序：`npm pack --dry-run` → 全量 e2e → `npm version 0.0.1`（或手工改 package.json）→ 本地 commit → **用户明确同意后** `npm publish` + git tag + push。
- **禁止**：push / release / tag / 上传产物未经用户明确同意；本地 commit、构建、测试、写文档可直接做。
- npm 包名 `dsh-federation`（无 scope）；仓库三远端：Gitee 主 + AtomGit 备 + GitHub 从站；GitHub 从站由镜像同步，不手工推。
- 对外表述三态：「已合并」≠「已发布」≠「用户吃到了」。三态必须分清，**未发版前明说「等下个 release」**；只本地 commit / 只合并代码，一律说「已合并，等下个 release」，不得说「已发布」。
- 公开文本（PR / issue / Release notes / `CHANGELOG`）只写事实：改了什么、为什么、门验结果（哪几套 e2e 全绿、`npm run check` 通过）；私聊验收口语、内部原话、自封头衔一律不进公开文本。
- **隐私内容一律不公开（2026-12-20 用户定）**：账号、密码、真实 IP（含 IPv6）、手机号码、
  Git 令牌/配对码等隐私或凭据，**不得出现在代码、文档、图片/截图、提交信息或 Release 正文中**；
  确需本机留档放仓库根 `private/`（`.gitignore` 已拉黑，不纳入 git 管理），对外一律脱敏成
  占位符或文档示例地址。历史万一已入库，须彻底清理 git 历史，不要只 `git rm` 了事。

---

## 6. 坑位索引（名字 = 触发词 = 锚点）

- `cli.mjs 未进 files` — `package.json` 漏列则装包后 CLI 不存在，必须 `npm pack --dry-run` 查。
- `禁写 /tmp` — 用户铁律，落盘到工作区。
- `npm pack 与 pnpm pack` — 哈希口径不同，产物只用前者。
- `build 不查类型` — JS 无 typecheck，`node --check` 兜底。
- `测试 daemon 不 dispose` — 进程无法干净退出，CI 假绿。
- `单帧 < 64KB` — file-chunk 原始 24KB / base64 32KB，超限会被传输层拒。
- `文件名路径注入` — 拒绝任何 `/` `\` `..` 与控制字符；basename 之后不再放行。
- `上下文有界` — 20 条 / 单条 2000 字 / 总量 16000 字，executor 层强制。
- `sessionId 安全字符集` — `[A-Za-z0-9_-]{1,128}`，非法值退化为新 UUID。
- `失败不回显路径` — 内核错误文本可能含宿主绝对路径，一律收敛成固定码。
- `默认模型优先级` — 单次 params > 运行时 `/federation/model` > config > 宿主默认。
- `README 双站/双语漂移` — 改能力必须同批改 `README.md` 与 `README_EN.md`；机器向内容写进 `docs/TECHNICAL.md` / `docs/TECHNICAL.en.md`，别堆回 README（README 只留快速上手）。
- `会话级槽位新会话丢 entry` — 界面**入口**不要注入 `conversation.composer.dock` 这类 session scope 槽位，新会话声明重建时 entry 丢失；用 root scope 的 `plugins.tab`。纯展示胶囊可用 session scope：输入框内精简版走 `conversation.input.left`（模型选择器前），下方状态条原版走 `conversation.composer.dock`，丢了最多没数字、不影响派活。回归见 `test/entry-slot.mjs`。
- `非 baseline 服务别进静态 inject` — 静态 `inject` 是硬依赖：fiber 激活时等服务就绪，服务缺席/未就绪就整包 activate 失败、被回滚（0.0.9 在 0.3.0-rc.3 上因此从 0.0.9 退回 0.0.7）。`inputTriggers` 由 `dsh-client-ui-input-trigger` 插件动态注册，不是内核 baseline——必须 `ctx.inject(['inputTriggers'], …)` 动态等待，服务缺席只降级对应功能。Host 侧 `systemPrompt`/`tools` 同理：没声明进 inject 时用可选链 `ctx.systemPrompt?.section` 会静默跳过、功能加载成功却不生效，改用 `ctx.inject`。回归 `test/member-environment.mjs`。
- `成员简报只记名字不记路径` — 成员工具能力（adb/hdc 等）只上报工具名，不采集可执行文件路径/IP/主机名/令牌；开启主机名需显式 `includeHostname: true`。回归 `test/member-environment.mjs` 断言画像无 `/` 与 `192.`。
- `路径/工具/端口固定场景` — 见 §1.3 宪法级原则：非必要不固化主机名/盘符/安装目录/工具绝对路径/固定端口；本机自举只写本机 `var/`，`hello` 与回执不传路径；测试用动态端口（`listenPort: 0`）。回归 `test/loop-chain.mjs`、`test/dispatch-progress.mjs`。
- `成员引进 prompt 与 @ 派活` — 成员 hello 上报 env → daemon 存 peer → `systemPrompt.section` 注入成员清单 + `federation_dispatch` 工具；会话里 `@` source 走 `InputTriggerSource`（candidates/codec.serialize/matchEnter），「@成员 任务」整行拦截调 `/federation/invoke` 不走本地 agent。serialize 是「把成员引进 prompt」的落点。回归 `test/member-environment.mjs`。
- `iroh 双 serve 连不上` — iroh + 会合发现时自动走 mesh 全互联（每台主机同时 serve + dial 所有其他节点），不要再让用户填 serve/dial；静态 ticket 无发现才保留单连。回归见 `test/iroh-fullmesh.mjs` 与 `test/mesh.mjs`。
- `端口 0 与空白名单 = 节点全灭` — `listenPort: 0` 让 `ready=!!listenPort` 为 false，daemon 不启动且 health 等路由 404；`allowedPeers: []` 是显式拒绝所有。端口留空/0 取默认 43010，空名单改为放行，另加黑名单优先拒绝。回归见 `test/peer-policy.mjs`。
- `联机规则要写给人看` — 见 §1.2 宪法级原则：跨主机配置里「必须一致」与「必须不同」混在一起，用户靠猜连不上。面板顶部直接写规则（每台唯一 / 两端一致 / 本机设置 / 本机凭据），每个字段说明前带同样标记；名称默认取 peerId 不再填第二个名字。
- `模型目录是可选服务 + 回退只认模型级失败` — 模型多选数据源 `modelController.catalog()`（可选，退回 `llm`，再退手动）不进静态 inject，`/federation/models` 注册在 daemon 早退之前；回退仅在 create 抛错 / whenIdle runtime-error / 空正文时按 `modelChain` 切下一个，timeout/cancelled/显式 sessionId/单次覆盖不回退。回归 `test/model-fallback.mjs`。
- `Release 资产 302 不跟跳` — Gitee release 下载链接会 302 到 `attach_files`，必须显式 `redirect:'follow'`（裸 curl 不跟跳）；且三站速度差异极大（本机实测 AtomGit 0.43s / Gitee 3.78s / GitHub 60s 超时），下载二进制不能只挂一个源。三源竞速 + sha256 交叉校验，回归见 `test/iroh-download.mjs`。
- `派活会话 meta.cwd 不能空` — executor 给 `agentLoop.create` 的 `meta.cwd===undefined` 会让会话落 `_no-cwd` 分区，UI 按工作目录分区加载报 `session/not-found`（"内容发过来却不执行/看不到"错觉）。必须传明确字符串：显式 cwd > `workingDirectory.defaultDirectory` > `process.cwd()`，都取不到也传空串。回归 `test/cwd-meta.mjs`。
- `幂等失败也要落表` — 入站 invoke 的 `idempotencyKey` 去重必须成功/失败都结算落表；只落成功的去重表在超时重发时会重复执行失败任务。借鉴 ds-harness-remote `IdempotencyStore`，inflight 只内存、settle 落盘。回归 `test/idempotency.mjs` + `test/integration-new.mjs`。
- `能力位只增不撤` — hello 的 capabilities 用 `<capability>-vN`（agent-v1/file-v1...），派活前按能力位协商；裸名向后兼容旧 peer。同一能力迁移不重命名。回归 `test/capabilities.mjs`。
- `高危审批不能永久挂起` — 机器对机器无人值守，permissionMode=default 的高危能力待审批必须有超时默认拒绝（approvalTimeoutMs），绝不无限等待。回归 `test/permission.mjs` + `test/integration-new.mjs`。
- `集成测试拨号顺序` — LocalTcpTransport 的 dialTo 端要先起被拨方再起拨号方，反序会连不上而静默超时。回归 `test/integration-new.mjs`。
- `未 inject 服务别用可选链读属性` — cordis 对未声明进 inject 的属性访问**直接抛错**（`cannot get property "X" without inject`），`ctx.workingDirectory?.x` 的可选链挡不住 throw，激活即失败回滚（0.0.12 栽在这：cwd 取值读 `ctx.workingDirectory?.defaultDirectory`）。非 baseline 服务一律用 `ctx.get?.('name')` 取（缺席返回 undefined）。回归 `test/cwd-meta.mjs` 的 Proxy mock（未注入属性访问抛错）。与 `非 baseline 服务别进静态 inject` 同源。
- `stub 事件结构别造假` — executor 的 `extractAssistantText` 曾读 `rec.data.type`，但真实内核 `SessionEvent` 的 type 在**事件顶层** `rec.type`、正文在 `rec.data.message`。测试 stub 把 type 造假在 `rec.data.type` 才全绿，真实 agent 一跑就提取不到正文 → 派活回 `runtime-error`（0.0.14 修）。**mock 必须按消费侧的真实数据结构造**，别按实现方便造。回归 `test/context.mjs` 的 stub 已换成真实结构。

- `被派活方不许自动续跑` — 派活会话（`fed-` 前缀）若被 agent 擅自 `create_goal`（内核默认 arm），`dsh-goal-round-driver` 在本轮 idle 后自动续跑 → 反复执行/重建会话/拆任务再派回死循环。0.0.15 只拦了工具层二次转派；0.0.16 加两层：FED_GUARD 明禁 create_goal/resume/定时续跑，执行层订阅 `goal/changed` 对派活会话 armed goal 立即 `disarm`（`ctx.get('goals')` 安全取、事件 live agent + id 比较、末轮兜底）。回归 `test/receipt-time.mjs`。
- `回执要绝对时间别只给耗时` — 派活结果此前只给 `durationMs`，用户要「开始/完成」时间点。0.0.16 起 executor 成功/失败都带 `startedAt`/`endedAt`（ISO）+ `startedAtText`/`endedAtText`（可读）+ `durationMs`；`invoke-done` 帧透传（成功在 result、失败在帧顶层），工具 schema/render 与 REST 同步带。改 wire 字段已同步 transport typedef + DETAIL 双语。回归 `test/receipt-time.mjs`。

- `会话进度只能等回执，卡住就两眼一抹黑` — federation 原是单向 push（只回 `invoke-event`/`invoke-done`），对端 agent 卡死时派活方只见 `pending`。0.0.17 加 `invoke-status`/`invoke-status-resp` daemon 层 pull 帧：对端 daemon **从在途表直接答**，绕开 agent 会话。`taskProgress` 旁路表 + `statusSnapshot()` + `queryStatus(target,callId,timeoutMs)`，快照带绝对时间 `startedAt`/`elapsedMs`、不回显路径；能力位 `status-v1` 只增不撤。入口：`federation_status` 工具 / REST `/federation/status` / CLI `progress`。旧版对端不认帧 → `timeout`，peer 离线 → `peer-not-found`。回归 `test/status.mjs`。
- `模型回退别新开会话` — `modelChain` 回退原实现每个候选都 `create(sessionId=fed-UUID)`，模型执行力不行时切下一个等于新开派活会话。0.0.17 改为整个回退循环固定 sessionId：agent 已建成用内核 `agent.model.select({provider,model,reasoningEffort})` 在当前会话切模型 + `followup` 重投，不重新 create（内核自动插 `[model changed: …]`、历史连续）；create 失败才用同一 sessionId 重建，老内核无 select 降级重建标 `degradedSelect`。goal guard 提到 run 层只装一次（闭包读 state.agent）。回执带 `sameSession:true`/`modelSwitches:[…]`。回归 `test/model-fallback.mjs`（断言 create 1 次 / select 记录 / sessionId 一致）。

- `显式 sessionId 绕过 fed- 守卫` — 工具层唯一硬闸是 `exec.agent.id.startsWith('fed-')`，executor 原先把外部 sid 原样用 → 被派活方拿非 fed- 会话再派回原节点形成 A→B→A。0.0.18 executor 强制 `fed-` 前缀（外部 sid 也加、大小写变体不重复加），工具守卫 `/^fed-/i` + `exec.agent` 缺失 fail-closed，FED_GUARD 明禁派生 subagent。回归 `test/loop-guard.mjs`。
- `inflight 重复静默丢弃 = 重试饥饿环` — `daemon.js` 幂等 `begin(key)` 失败时原实现静默 `return` 不发帧，派活方等自己超时再重试成环。0.0.18 改挂起等结算后重放（带上限）+ close 唤醒；幂等结算记录回放绝对时间。回归 `test/retry-inflight.mjs`。
- `degradedSelect 让 goal guard 失效` — 模型回退 select 失败时把 `state.agent` 置 null，guard 的 `liveAgent.id !== state.agent.id` 恒真，旧 agent 的 armed goal 永久残留续跑。0.0.18 置 null 前先 disarm 旧 agent。回归 `test/goal-guard-degraded.mjs`。
- `重连固定间隔 = 风暴 / 假绿断言` — `local-transport.js` 固定 1s 重连改指数退避 250ms→30s；`daemon.js` `this.options.logger`（constructor 从未赋值 `this.options`）改 `this.logger`；`test/reliability.mjs` 读恒为 0 的 `seenInbound` 是假绿，改读 `idem.stats().size`。

- `跨节点回环 daemon 层无人拦` — 工具层 `fed-` 守卫只管本机 agent，REST/CLI/子 agent 转派能形成 A→B→C→A。0.0.19 `invoke` 帧加 `via?: string[]`（只增不撤），入站发现含本机 id 即回 `loop-detected` 不执行；否则追加本机 id 传给 executor → `agent.federationVia` → 工具续传。`onEnvelope` 的 invoke 路由必须透传 `framed.via`，否则链到不了 `onInvoke`（loop-chain 测出「含本机仍执行」）。回归 `test/loop-chain.mjs`。

- `子 agent 派生绕过 fed- 守卫` — 内核 `childSessionMeta()` 只挑五个白名单字段，插件自定义 meta 不继承。0.0.19 订阅 `subagent/start`（`id`→`parentSessionId`）维护有界谱系图，工具守卫调纯函数 `isFederationDescendant()`（`host/loop-guard.js`）上溯至多 16 跳；事件未到时用 `header.origin==='subagent' && /^fed-/i.test(header.parentSession)` 兜底，sid 缺失 fail-closed。判定以 `origin` 为准（`parentSession` 单看不足以分类）。回归 `test/loop-guard.mjs`。

> 新坑位：名字加进上面清单 + 原文写进 `docs/DETAIL.zh.md` 并补 `### 同名` 锚点。

- `派活约束与成员清单在 system prompt 里打架` — `FED_GUARD` 自 0.0.15 走 user message 前缀，但 system prompt 的 `federation-peers` 仍写着「可派活」，两套相反指令并存且与任务正文同 role。0.0.21 把 `FED_GUARD` 导出为单一来源：`federation-peers` 按会话条件返回空串，`federation-exec-guard` 按同一条件返回 `FED_GUARD`，判定复用工具层 `isFederationDescendant(session?.id, session?.header, subagentParents)`（含子 agent 谱系与 `session` 缺席 fail-closed），executor 前缀保留兜底、硬守卫不动。回归 `test/fed-guard-prompt.mjs`。
- `内核工具引导段在派活会话里和 FED_GUARD 对撞` — 内核 `tool:goal`/`tool:schedule`/`tool:workflow`/`tool:ralph`/`tool:subagent`/`team:policy` 的 order 2400–2800 排在 `federation-exec-guard`(590) 之后，教模型建目标/派生子 agent/定时续跑；`@成员` 触发器与 REST `/federation/invoke` 又能绕过工具层 `dispatch-loop-guard`。0.0.21 在派活 agent 的 `agent.ctx` 装作用域级硬守卫（`tools.restrict({deny})` + 同名 `systemPrompt.section` 空文本覆盖，普通会话零影响），`@成员` 按 `session.sessionId` 拒绝 `fed-` 且 REST 带 `sessionId`/`via` 兜底；另修工具描述指向空 section、失败回执丢时间、patch 默认漂移与 `name`/「房间码」残留。回归 `test/fed-contradictions.mjs`。
- `房间 list 只读磁盘 = 发了看不到` — `pushRoom` 写内存缓冲 + 可选磁盘，`federation_room list` 原只读 `roomStore.read()`；`roomStoreDir` 留空时 `send` 成功却列不出，对端 daemon 实际已收到（loopback 实测 `subscribeRoom` 命中）。0.0.22 统一 `readRoomMessages()` 合并内存 + 落盘、去重排序，`/federation/room/rooms` 纳入内存房间；默认不强制落盘。回归 `test/room-list.mjs`。
- `派活工具 await 到底 = 本地 agent 卡住` — `federation_dispatch` 原 `await invoke()` 等 `invoke-done`，本地执行被工具阻塞；完成结果只在当次回执/可选落盘历史可取。0.0.22 加 `wait:false` 立即返回 callId，后台结算写有界内存表 `asyncResults`，新工具 `federation_result` 取回；默认同步语义不变，`federation_result` 纳入派活会话拒绝清单。回归 `test/background-dispatch.mjs`。
- `成员角色要本机视角且任务板要合并两路` — 把对端当团队成员管理时，角色/职责是【本机设置】，有界 64、落盘 `var/federation-team.json`，不跨主机同步、不采路径/IP/令牌；`federation-peers` 注入角色让 agent 知道派给谁。`federation_tasks` 需合并 `daemon.statusSnapshot()` 在途 + `asyncResults` 已完成（后台结果必须记 `target` 才能按 peer/role 过滤），两工具加入派活会话拒绝清单防反向管理。回归 `test/team-management.mjs`。
- `胶囊样式 + 面板 useState 顺序` — 输入框工具行（`conversation.input.left`）与输入框下方状态条（`conversation.composer.dock`）统一 `border-radius:999px` + 底色描边胶囊，只用主题白名单 token（`--dsw-alias-bg-layer-2` 做 hover，不存在 `--dsw-alias-interactive-bg-hover`；回归 `test/bugfix-regressions.mjs`）。`client.js` 的 `FederationPanel` 新增 useState 会平移后续索引，`test/panel-ux.mjs` 与 `test/settings-ui.mjs` 按索引喂 mock state 必须同步改；`team-ui-api.mjs` 守本机管理面 REST 与胶囊样式。
- `跨 peer 帧归属与幂等命名空间` — `invoke-reconcile`/`invoke-status`/`invoke-cancel` 必须按来源 `from` 校验归属（否则任意 peer 可凭 callId 读他人结果或中止任务）；入站幂等键必须 `sha256(from + \0 + clean)` 隔离，禁止直接用 `idempotencyKey || callId`。越权只回固定码 `capability-forbidden`、不回显路径/正文。回归 `test/security-hardening-20261223.mjs`。
- `read-only 禁单要含 profile-write 与通用代码执行` — 黑名单式授权极易漏 `run_code`/`cua_run_code`/`codebuddy_ask`；`FED_READ_ONLY_DENIED` 必须 ⊇ `FED_PROFILE_WRITE_DENIED` ⊇ `FED_DENIED_TOOLS`。非回环 direct 监听缺 authToken 不启动 daemon，但管理面 `/federation/diagnostics` 仍须可达并报 error（回归 `test/hardening.mjs` 的 diagnostics 用例）。
- `FED2 密文帧与每连接抗重放窗口` — 测试版不向前兼容：主密钥 `scryptSync`、每帧随机 salt + `hkdfSync` + AES-GCM（`FED2.`），明文与 `FED1.` 一律拒绝；抗重放窗口按**每连接**建，否则 `helloCache` 在新连接重放 hello 会被误判。回归 `test/audit-fixes.mjs` + `test/encryption.mjs` + `test/security-hardening-20261223.mjs`。
- `full 授权同样 fail-closed 与 tools.guard 兜底` — 内核 ToolsService 有 `restrict` 与 `guard` 两种硬守卫，`installFedExecutionGuards` 依次尝试，两者皆无则含 `full` 在内全部 fail-closed；测试替身必须补真实 `agent.ctx.tools`，否则误红。回归 `test/reliability-fixes.mjs` #6 + `test/security-hardening-20261223.mjs`。
- `脱敏回归要测异常路径而非只测函数` — R1 曾只测 `redactTicket()` 本身，漏掉 `host/iroh-tunnel.js` 的 `waitForLocalPort` 第 160 行异常路径形成假绿；修复后必须直接触发该路径断言异常文本不含 ticket。回归 `test/security-hardening-20261223.mjs` R1。
- `跨主机都要 authToken 且心跳重校验` — 非回环 direct 与 iroh/mesh 均须配 `authToken`；`LocalTcpTransport.resolveFrom` 对已绑定 socket 的后续 hello 仍要恒定时间校验，防止持有 ticket 者自报白名单 peerId；会合服务默认回环、禁静默开放模式、token 走 Header。回归 `test/security-hardening-20261223.mjs` R4/R6/R7。
- `测试不固化宿主二进制路径` — 5 套 iroh 测试改用 `resolveIrohBinary()` 动态探测（显式路径校验失败降级自动探测，不崩溃），下载用例按 `process.platform` 选资产；`IROH_SERVE_BIN` 指向失效路径时全量回归仍可通过。回归 `test/iroh-download.mjs` + `test/iroh.mjs` / `mesh` / `reconnect` / `rendezvous` / `iroh-fullmesh`。
- `认证前别发含 authToken 的 hello` — `LocalTcpTransport.accept` 原对任意入站连接无条件先发 `helloCache`（`outgoing()` 追加 token），持有 ticket/可达端口者不认证即拿到 token 并冒充任意 peerId（R4 失效）；必须客户端先发带 token hello、服务端校验绑定后才回发，`broadcast` 也只写已绑定 socket。回归 `test/encryption.mjs` + `test/security-hardening-20261223.mjs` H1。
- `PTC run_code 不能进 tools.restrict` — 内核 `dsh-tools` 把 `run_code` 作为保留程序入口，`restrict({deny})` 含它即抛错导致整次守卫失败；必须从 restrict 禁单剔除并叠加 `tools.guard` 执行期硬拒，测试替身要复现该校验而非空实现。回归 `test/security-hardening-20261223.mjs` H2/M6。
- `宿主沙箱 tools 没有 restrict/guard` — cordis `sandboxTools` 只向插件暴露 `register`/`schemas`/`get`（安全设计），启动期 `ctx.get('tools')` 探测恒判无守卫；硬守卫实际装在 `agent.ctx.tools`。0.0.32 把启动探测当作 `dispatch-guard-v1` 唯一依据又前置拒绝未宣告的对端，形成双向自锁；必须以执行期安装结果动态同步能力位、失败即撤回并 fail-closed。回归 `test/dispatch-guard-diagnostics.mjs` 第 6 组。
- `诊断别只信 audit.read + 守卫缺席要写进 hello 能力位` — `auditLogDir` 留空时 `AuditLog` 既不缓冲也不落盘，`/federation/diagnostics` 若只读 `audit.read({event:'fed-guard-degraded'})` 会把 M9 fail-closed 报成假 `ok`；守卫探测结果与降级次数必须常驻内存并直读。内核缺 `tools.restrict`/`tools.guard` 时还须在 hello 不宣告 `dispatch-guard-v1`，派活方前置拒绝 `unsupported-capability` 并带修复指引，不再白建 agent 拿模糊 `capability-forbidden`。回归 `test/dispatch-guard-diagnostics.mjs` + `test/capabilities.mjs`。
- `跨主机 authToken 别硬编码默认值，也别让用户手填` — 私密会合仓 token 已由 `loadToken()` 自动读取；0.0.31 起 `host/crypto.js` 的 `deriveAuthToken(source, scope)` 用 HKDF-SHA256 单向派生帧 authToken，两端共享同一私密会合 token 即自动一致、免手填且无法反推 gitToken。显式 `authToken` 优先，无私密仓 token 仍 fail-closed；诊断与配置只报 `authTokenSource` 类别，不回显明文。回归 `test/auth-token-derivation.mjs`。
- `cordis 未注入属性不能用可选链` — `ctx.tools?.restrict` 在 cordis 上仍会抛 `cannot get property "tools" without inject`，`apply()` 阶段直接激活失败；必须用 `try { ctx.get('tools') } catch {}` 安全取服务（与 `ctx.get('workingDirectory')` 同口径）。回归 `test/dispatch-guard-diagnostics.mjs` 第 5 组。
- `守卫 catch 吞异常 = 诊断盲区` — `installFedExecutionGuards` 的 `restrict()` / `guard()` catch 不可空吞；用 `guardErrorDetail()` 脱敏收集 `restrict-threw:` / `guard-threw:`，经 `onGuardState` / `onGuardFailure` / fail-closed `detail`（≤400 字）与 `/federation/diagnostics` 透出；派活方 `host/daemon.js` 接收 `invoke-done` 失败帧也须透传 `detail` 并在 `federation_dispatch` / `federation_result` 渲染，否则只回固定码导致盲改。固定 `reason` 与 fail-closed 不变、不回显宿主绝对路径。回归 `test/dispatch-guard-diagnostics.mjs` 第 7/8 组。
- `没取证就改守卫 = 盲发版本` — 跨主机派活失败时，先看接活端 `/federation/diagnostics` 完整文案与真实异常、区分观察到/推断/未验证；自建 harness 报的异常须先排除替身假证据（如绕过 cordis `createTraceable` 的 `ctx.tools` 绑定）再据此改代码。同一问题连发两版未解即停发回取证，无新证据不许发版。
- `守卫方法解构丢失 this 绑定` — `installFedExecutionGuards` 必须 `tools.restrict(...)` / `tools.guard(...)` 保留 receiver，禁止 `const restrict = actx.tools.restrict` 解构裸调；Cordis `createTraceable` 的 `createShadowMethod` 靠 `this` 提供 agent scope ctx，`dsh-tools` 的 `restrict` 读 `this.ctx`、`guard` 读 `this.guards`，解构即 `this===undefined` 抛 TypeError → M9 fail-closed 双向自锁。审计 `AuditLog.record` 须落 `diagnostics` 否则异常被丢。回归 `test/dispatch-guard-diagnostics.mjs` 第 9/10 组。
- `executor 异常空吞 = runtime-error 盲区` — `agentLoop.create` catch、空正文、run 异常三处必须带脱敏 `detail`（`agent-create-failed:` / `empty-assistant-text` / `agent-run-failed:`），复用 `guardErrorDetail()` 不回显宿主绝对路径；daemon 与工具层已透传 `detail`，executor 不补则跨主机失败原因全丢。回归 `test/dispatch-guard-diagnostics.mjs` 第 11 组。
- `daemon onInvoke 空吞 = 裸 runtime-error` — `host/daemon.js` 的 `onInvoke` catch 与 `transport.send` catch 同样必须带脱敏 `detail`（`invoke-internal-error:` / `transport-send-failed`），否则 executor 外层或 daemon 内部异常进不了 `invoke-done` 帧；回归 `test/dispatch-guard-diagnostics.mjs` 第 12 组。
- `invoke() 失败 entry 丢 detail` — `index.js` 的 `invoke()` 失败 `entry`（写结果表）与 `!ok return` 两处都必须带 `result.detail`，否则对端 `invoke-done` 与 daemon 层透传全被本机截断；只测 daemon 层与 schema/render 字符串会假绿。回归 `test/dispatch-guard-diagnostics.mjs` 第 8 组断言两处透传。
- `autoResumeSession 撞已存在 session` — `executor.js` 用 `agentLoop.create` 是新建语义，复用 `federation-sessions.json` 的 `fed-` ID 若在对端持久化会话表已存在会抛 `session "<id>" already exists` 导致入站全断；捕获后降级新建同前缀会话一次并标 `sessionRecreated:true`。回归 `test/dispatch-guard-diagnostics.mjs` 第 13 组。
- `0.4.0 移除 agentLoop.create` — DSH 0.4.0-alpha.2 起 `ctx.agentLoop.create` 已移除，建 agent 改用 `ctx.agents.create({ sessionId, agentOptions, meta })`（返回 `{ agent, dispose }`，取 `agent`）；`agents` 不进静态 inject（0.3.x 无此服务，进了会让 0.3.x 整包激活失败），由 `host/executor.js` 用 `ctx.get('agents', false)` 动态探测，探测不到时回落 `ctx.agentLoop.create(sessionId, agentOptions, meta)`。autoResume 撞已存在会话的重建也走同一 `createFedAgent`。现有测试替身仍 stub `agentLoop`（覆盖 0.3.x 回落），0.4.x 路径无独立 stub。回归见 `test/cwd-meta.mjs` / `test/e2e.mjs`；`engines.dsh` 同步放宽为 `>=0.3.0-rc.1`。
- `续接会话 UNKNOWN_MODEL 无回退` — 跨主机 `modelChain` 不一致时续接会话只取首候选（`executor.js:704`），若该模型在对端内核未配置会 `error:UNKNOWN_MODEL` 导致空正文全断；仅对 `UNKNOWN_MODEL` 特例允许同会话 `model.select` 沿 `fallbackChain` 切下一个，普通失败仍不回退。`turn/end.data.reason` 脱敏摘要用于定位（`agent/error` 只 emit 不落 session）。回归 `test/model-fallback.mjs` 的 `resume-unknown-model`。

---

## 7. 制度来源

本文件借鉴 `dsh-remote-bridge/AGENTS.md` 的制度设计（命令口径、坑位索引、发版纪律、对外表述三态、§2.5 开工口径），按本项目特色裁剪：本项目是纯 JS 自包含插件，无 typecheck / 无 pnpm check / 行数预算更松，故不设债务台账与 `@patch` 四要素，改以「帧优先、REST 只减不增、包内文件门禁」为核心。
