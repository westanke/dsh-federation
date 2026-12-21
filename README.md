# dsh-federation

把多台 DSH 服务端拉进一个协同网络：**互相派活、互相通信、互传文件**。自包含，不依赖 `dsh-remote-bridge`。

## 安装

1. 打开 DSH 插件页 → **插件市场 / 发现** tab → 安装源选「默认安装源」。
2. 搜索 `dsh-federation`，安装最新版本（当前 **0.0.14**）。
3. 装完在插件页顶部出现 **联邦网络** tab；未配置节点 ID 时面板显示「未启用」属正常。

> 升级同理：插件页 → 已安装 → 移除 `dsh-federation` → 重新安装目标版本，激活成功后会自动重载。

## 设置

**方式一（推荐）**：插件页 → 联邦网络 tab → 设置分区，展开「基本 / 网络与节点 / 会合发现 / 模型与高级」分组填写，保存后自动重载。能自动获取的字段（hostId、iroh 二进制、ticket 等）无需手填。

**方式二**：手写 `cordis.patch.yml`（完整字段见[技术参考](docs/TECHNICAL.md)）。下面是一份**可直接抄的推荐配置**（已按联机规则标注；密钥一律留空或走环境变量，切勿入库）：

```yaml
- id: federation-panel
  config:
    # 【每台唯一】节点 ID，两端不能重名
    peerId: dsh-uos
    # 【本机设置】监听端口 43010；同机多实例需各自不同，留空/0 取默认值
    listenPort: 43010
    listenHost: 0.0.0.0          # 0.0.0.0 = 所有网卡；回环调试用 127.0.0.1
    # 【两端一致】传输模式：direct(TCP) / iroh(P2P 隧道) / mesh(全互联)
    transportMode: iroh
    # 【两端一致】会合方式：私有 Git 仓库交换 ticket，NAT 后自动发现对端
    rendezvousBackend: git
    gitPlatform: gitee
    gitOwner: westanke            # 改成你自己的仓库 owner
    gitRepo: federation-RENDEZVOUS # 改成你自己的私有仓库名
    gitToken: ''                  # 【本机凭据】Gitee 私人令牌：留空走环境变量 DSH_FED_GIT_TOKEN，勿写进文件
    # 【本机设置】派活会话工作目录，留空跟随宿主默认（建议填你常用的 DSH 工作区）
    cwd: /media/wangke/OFFICE/workspace
    # 【本机设置】派活日志落盘，便于排障；留空=不落盘
    invokeStoreDir: var/federation-invoke
    auditLogDir: var/federation-audit
    # 【本机设置】默认模型回退链：第 1 个为主模型，失败时按序回退
    modelChain:
      - provider: workbuddy
        model: hy4flash-free
      - provider: workbuddy
        model: hy4flash
      - provider: workbuddy
        model: glm-5.3-flash
      - provider: agnes
        model: agnes-3.0-flash
      - provider: deepseek-account
        model: deepseek-flash
```

**密钥处理**（三种都不要写进 `cordis.patch.yml`）：
- `gitToken`：留空走环境变量 `DSH_FED_GIT_TOKEN`（或面板里填，面板不回明文）。
- `authToken` / `rendezvousToken` / `sharedSecret`：两端一致，留空表示不启用对应加密；要启用就在面板里填。

**联机规则**（面板顶部也写了）：
- 每台主机必须不同：`peerId`。
- 互通信的两端必须一致：`transportMode`、会合方式（`rendezvousBackend` / `gitPlatform` / `gitOwner` / `gitRepo`）、`authToken`。
- 本机设置即可：端口、节点名单（`allowedPeers` 留空=接收所有）、工作目录、模型链。
- 两端各自填自己的凭据（Git 令牌），不要互抄。

配好后回到「联邦网络」tab，能看到对端节点即可派活。`peerId` 填了才启用。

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
