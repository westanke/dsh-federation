# dsh-federation

Connect multiple DSH servers into one network so they can **dispatch work to each other, exchange messages, and transfer files**. Self-contained — no dependency on `dsh-remote-bridge`.

## Get started

1. Open the "Federation Network" tab on the DSH plugins page → "Settings" section.
2. Set your local `peerId` and listen port; set the peer address on the other side; list each other in `allowedPeers`.
3. Save — the plugin reloads automatically. Back on the "Federation Network" tab, pick a node and dispatch work.

Or write `cordis.patch.yml` directly (all fields in the [technical reference](docs/TECHNICAL.en.md)):

```yaml
- id: federation-panel
  config:
    peerId: peer-a
    listenPort: 43010
    allowedPeers: [peer-b]
    dialHost: ''        # set the peer address on one side
```

Enabled only when both `peerId` and `listenPort` are set; otherwise the panel shows "not enabled".

## What it does

- **Dispatch**: hand tasks to a remote DSH agent for real execution; results flow back. Supports cancel, streaming, batch, history, and session resume.
- **Messages**: room broadcast, multi-node full mesh, end-to-end encryption.
- **Files**: cross-host chunked transfer, SHA-256 verified before commit.
- **Cross-subnet**: iroh tunnel / rendezvous / private Git repo ticket exchange — works behind NAT; every host serves and dials all others in full mesh.

## Docs

- [Technical reference](docs/TECHNICAL.en.md) — config fields, REST endpoints, architecture, verification status, cross-subnet details.
- [Panel overview](docs/DETAIL.md) — what the plugins-page tab panel looks like.
- [中文](README.md)

## License

Original code; icon and preview are original SVGs.
