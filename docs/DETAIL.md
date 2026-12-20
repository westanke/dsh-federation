![联邦协同面板](preview.svg)

在对话输入框下方显示一条紧凑胶囊：状态点 + peer 数量。点开是可交互面板——列出已连接的 DSH 节点，选一个节点、输入任务，点「派活」即可让对端的 DSH agent 真正执行，结果直接显示在面板里。

未配置联邦 daemon 时（缺 peerId/listenPort），胶囊显示「未启用」，不展示任何虚构节点。

Configuration is in the [technical reference](TECHNICAL.en.md) under "Configuration": each side sets peerId/listenPort, lists the other in allowedPeers, one side sets dialHost/dialPort, and specifies the local provider/model for remote tasks.
