![联邦协同面板](preview.svg)

在对话输入框下方显示一条紧凑胶囊：状态点 + peer 数量。点开是可交互面板——列出已连接的 DSH 节点，选一个节点、输入任务，点「派活」即可让对端的 DSH agent 真正执行，结果直接显示在面板里。

未配置联邦 daemon 时（缺 peerId/listenPort），胶囊显示「未启用」，不展示任何虚构节点。

配置方法见仓库 README 的「配置」一节：两端各设 peerId/listenPort，allowedPeers 互列，一端填 dialHost/dialPort 主动拨号，并指定本机执行对端任务的 provider/model。
