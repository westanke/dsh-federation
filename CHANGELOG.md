# Changelog

## Unreleased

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
