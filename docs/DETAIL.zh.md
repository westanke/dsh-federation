![输入框下方的联邦状态栏](preview.svg)

在对话输入框下方显示一枚紧凑胶囊：状态点 + 节点数量。点开是可交互面板——列出已连接的 DSH 节点，选中一个、输入任务、点「派活」即可让对端的 DSH agent 真正执行，结果直接显示在面板里。

未配置联邦 daemon 时（缺少 peerId/listenPort），胶囊显示「未启用」，不展示任何虚构节点。

配置方法见[技术参考](TECHNICAL.md)的「配置字段」一节：两端各设 peerId/listenPort，allowedPeers 互列，一端填 dialHost/dialPort 主动拨号，并指定本机执行对端任务的 provider/model。关闭插件后胶囊消失，输入框其余部分不受影响。

选择 `transportMode: iroh` 时，serve 端在 `/federation/iroh-ticket` 发布 ticket，dial 端填入该 ticket 即通过 iroh 隧道互联；面板状态点同样反映 peer 在线情况，链路类型可在面板读取。

如果两台主机都在 NAT 后、彼此不可达，可再配一套会合服务：两端填相同的会合地址/房间码/密钥，serve 端自动登记 ticket，dial 端自动发现，无需手工复制 ticket。

面板现在有「派活 / 房间」两个标签：派活把任务交给对端 agent；房间给所有节点广播一条消息（可指定单个目标），消息在面板内按节点分组显示。派活带端到端超时（默认 90s，可用 `timeoutMs` 调整），对端卡住或崩溃会收敛为失败，不会永远停在「执行中…」。
