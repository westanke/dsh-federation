# dsh-federation

把多台 DSH 服务端拉进一个协同网络：**互相派活、互相通信、互传文件**。自包含，不依赖 `dsh-remote-bridge`。

## 装好就能用

1. 打开 DSH 插件页的「联邦网络」tab →「设置」分区。
2. 填本机 `peerId`、监听端口，另一端填对端地址；两端 `allowedPeers` 互列。
3. 保存后自动重载。回到「联邦网络」tab 即可选节点派活。

也可以手写 `cordis.patch.yml`（完整字段见[技术参考](docs/TECHNICAL.md)）：

```yaml
- id: federation-panel
  config:
    peerId: peer-a
    listenPort: 43010
    allowedPeers: [peer-b]
    dialHost: ''        # 一端填对端地址即可
```

`peerId` + `listenPort` 都填了才启用，否则面板显示「未启用」。

## 能干什么

- **派活**：把任务交给对端 DSH agent 真跑，结果回流；支持取消、流式、批量、历史、会话续接。
- **通信**：房间广播，多节点两两互联（mesh），端到端加密。
- **传文件**：跨主机分片传输，sha256 校验后落盘。
- **跨网段**：iroh 隧道 / 会合服务 / 私有 Git 仓库交换 ticket，NAT 后也能连；每台主机同时 serve + 拨号其他所有节点，两两全互联。

## 文档

- [技术参考](docs/TECHNICAL.md)——配置字段、REST 端点、架构、验证状态、跨网段细节。
- [面板说明](docs/DETAIL.zh.md)——插件页 tab 面板长什么样。
- [English](README_EN.md)

## 许可

代码原创，图标与预览图为原创 SVG。
