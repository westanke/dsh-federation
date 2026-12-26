# 联邦协同 dsh-federation

[![npm](https://img.shields.io/npm/v/dsh-federation)](https://www.npmjs.com/package/dsh-federation)
[![Gitee](https://img.shields.io/badge/Gitee-master-orange)](https://gitee.com/westanke/dsh-federation)
[![GitHub](https://img.shields.io/badge/GitHub-mirror-lightgrey)](https://github.com/westanke/dsh-federation)

[English](README_EN.md)

把多台 DSH 服务端拉进一个协同网络：**互相派活、互相通信、互传文件**。自包含，不依赖 `dsh-remote-bridge`；iroh/mesh 全互联，NAT 后也能连。

## 安装

插件页 → 插件市场 → 搜索 `dsh-federation` → 安装最新版。装完在插件页出现「联邦网络」tab；未填节点 ID 时显示「未启用」属正常。

命令行：`dsh plugin --profile web add dsh-federation`（桌面端把 `web` 换成 `desktop`）。

## 联机三句话

- **每台必须不同**：节点 ID `peerId`。
- **两端必须一致**：传输模式、会合方式、共享密钥。
- **本机设置即可**：端口、节点名单、工作目录、模型链。

面板顶部有同样一段人话说明，每个字段旁标了【每台唯一】/【两端一致】/【本机设置】/【本机凭据】。配置字段全表见[技术参考](docs/TECHNICAL.md)。

## 快速上手

1. 两端都进「联邦网络 → 设置」，填 `peerId`，把传输/会合配成一样，保存后确认能看到在线成员。
2. 会话里输入 `@成员名 任务` 回车，直接派活；或点输入框旁的联邦胶囊，选节点填任务。
3. 也可以直接对本地 agent 说「派活给某成员」「广播一条消息」「把文件发给某节点」。

面板只保留设置页；派活、房间、文件都在会话里做。

## 文档

- [技术参考](docs/TECHNICAL.md)——配置字段、REST 端点、架构、验证状态、跨网段细节。
- [实现细节](docs/DETAIL.zh.md)——协议帧与安全边界。
- [English](README_EN.md)

## 参与与许可

欢迎提 issue / PR：[Gitee 主仓](https://gitee.com/westanke/dsh-federation) · [GitHub 镜像](https://github.com/westanke/dsh-federation)。改 bug 先开 issue，公开文本只写事实。

代码原创，图标与预览图为原创 SVG。

本项目采用 [MIT License](LICENSE) 授权，已在 `package.json` 与 npm 包中声明。

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
