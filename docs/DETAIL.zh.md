![插件页的联邦网络 tab](preview.svg)

在 DSH 插件页（ Plugins ）注册一个独立的「联邦网络」tab（root scope，不随会话切换消失）：状态点 + 节点数量 + 四个分区（派活 / 房间 / 文件 / 设置）直接铺开。列出已连接的 DSH 节点，选中一个、输入任务、点「派活」即可让对端的 DSH agent 真正执行，结果直接显示在面板里。

未配置联邦 daemon 时（缺少 peerId/listenPort），面板显示「未启用」，不展示任何虚构节点。

配置方法见[技术参考](TECHNICAL.md)的「配置字段」一节：两端各设 peerId/listenPort，allowedPeers 互列，一端填 dialHost/dialPort 主动拨号，并指定本机执行对端任务的 provider/model。关闭插件后该 tab 消失，其余页面不受影响。

> **为什么入口是插件页 tab、状态胶囊在浮层**：早期版本把入口注入会话级 `conversation.composer.dock` 槽位；新开会话时该槽位的声明重建，插件注册的 entry 会丢失，导致「新会话看不到联邦入口」。现在完整面板放 root scope 的 `plugins.tab`（插件页独立 tab），状态胶囊放同样 root scope 的 `shell.overlay` 浮层（只显示状态点 + 节点数，让人一眼看到是否在线），两者应用生命周期内只声明一次，不受会话切换影响。详见 `调查报告/` 下相关记录。

选择 `transportMode: iroh` 时，serve 端在 `/federation/iroh-ticket` 发布 ticket，dial 端填入该 ticket 即通过 iroh 隧道互联；面板状态点同样反映 peer 在线情况，链路类型可在面板读取。

如果两台主机都在 NAT 后、彼此不可达，可再配一套会合服务：两端填相同的会合地址/房间码/密钥，serve 端自动登记 ticket，dial 端自动发现，无需手工复制 ticket。

面板现在有「派活 / 房间 / 文件 / 设置」四个分区：派活把任务交给对端 agent；房间给所有节点广播一条消息（可指定单个目标），消息在面板内按节点分组显示；文件跨主机收发；设置只列必须手填的字段，能自动获取的只读展示。派活带端到端超时（默认 90s，可用 `timeoutMs` 调整），对端卡住或崩溃会收敛为失败，不会永远停在「执行中…」。

### 会话级槽位新会话丢 entry

界面入口不要注入 `conversation.composer.dock` 这类 session scope 槽位：新开会话时该槽位的声明重建，之前注册的 entry 会丢失，表现为「新会话看不到联邦入口」。改用 root scope 的 `plugins.tab`（插件页独立 tab）+ `shell.overlay`（状态胶囊浮层），应用生命周期内只声明一次，不受会话切换影响。回归见 `test/entry-slot.mjs`——它真正加载 client 模块并调用 `apply`，断言同时注入两个 root scope 槽位、注册 id 与 label thunk。

### Release 资产 302 不跟跳

Gitee release 的下载链接不是直链：请求 `releases/download/<tag>/<asset>` 会 302 到 `attach_files/<id>/download/<asset>`。裸 `curl` 默认不跟跳，拿到的是 HTML 跳转页而不是二进制（把 HTML 当 iroh 程序落盘会在启动时报格式错）。Node `fetch` 默认 `redirect:'follow'`，但显式写上更保险。

只挂一个源还不够：本机实测同一份 5.7MB 二进制，AtomGit 0.43s、Gitee 3.78s、GitHub 60s 超时（只到 2MB）。所以 `host/iroh-download.js` 对三个源同时发起下载，谁先完整拿到且 sha256 匹配谁胜出，其余立即 abort；sha256 也从三源分别取并交叉验证一致才放行，防单源投毒。单源 20s 超时、64MB 上限，失败只回固定码，不回显宿主路径。回归见 `test/iroh-download.mjs`。
