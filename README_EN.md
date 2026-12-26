# Federation dsh-federation

[![npm](https://img.shields.io/npm/v/dsh-federation)](https://www.npmjs.com/package/dsh-federation)
[![Gitee](https://img.shields.io/badge/Gitee-master-orange)](https://gitee.com/westanke/dsh-federation)
[![GitHub](https://img.shields.io/badge/GitHub-mirror-lightgrey)](https://github.com/westanke/dsh-federation)

[中文](README.md)

Connect multiple DSH servers into one network: **dispatch work to each other, chat, and transfer files**. Self-contained — no `dsh-remote-bridge` needed; iroh/mesh full mesh works behind NAT.

## Install

Plugin page → Market → search `dsh-federation` → install the latest version. A **Federation** tab appears; "Not enabled" before setting a node ID is normal.

CLI: `dsh plugin --profile web add dsh-federation` (use `desktop` instead of `web` on the desktop profile).

## Three linking rules

- **UNIQUE per host**: node ID `peerId`.
- **MATCH on both ends**: transport mode, rendezvous backend, shared token.
- **LOCAL ONLY**: port, peer lists, working directory, model chain.

The panel repeats these in plain language and tags each field with 【UNIQUE】/【MATCH】/【LOCAL】/【CREDENTIAL】. Full field reference: [Technical reference](docs/TECHNICAL.en.md).

## Quick start

1. On both hosts open Federation → Settings, set `peerId`, match transport/rendezvous, save, and confirm peers show online.
2. In a chat, type `@peer task` and press Enter — or click the federation pill by the input box, pick a peer, and enter the task.
3. Or just tell your local agent: "dispatch a task to that peer", "broadcast a message", "send a file to that peer".

The settings panel only holds settings; dispatch, rooms, and files live in chat.

## Docs

- [Technical reference](docs/TECHNICAL.en.md) — config fields, REST endpoints, architecture, verification, cross-network details.
- [Implementation details](docs/DETAIL.md) — protocol frames and security boundaries.
- [中文](README.md)

## Contribute & license

Issues and PRs welcome: [Gitee main](https://gitee.com/westanke/dsh-federation) · [GitHub mirror](https://github.com/westanke/dsh-federation). Open an issue before code changes; public text sticks to facts.

Original code; icon and preview image are original SVG.

Licensed under the [MIT License](LICENSE), declared in `package.json` and the published npm package.

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information on that site.
