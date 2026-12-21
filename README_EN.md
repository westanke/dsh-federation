# dsh-federation

Connect multiple DSH servers into one network so they can **dispatch work to each other, exchange messages, and transfer files**. Self-contained — no dependency on `dsh-remote-bridge`.

## Install

1. Open the DSH plugins page → **Marketplace / Discover** tab → pick the "default install source".
2. Search `dsh-federation` and install the latest version (currently **0.0.14**).
3. A **Federation Network** tab appears at the top of the plugins page. Showing "not enabled" before a node ID is set is normal.

> Upgrading works the same way: plugins page → Installed → remove `dsh-federation` → install the target version again; the plugin reloads automatically after activation.

## Settings

**Option 1 (recommended)**: Federation Network tab → Settings section, expand the "Basic / Network & peers / Discovery / Models & advanced" groups and fill them in; saving reloads automatically. Fields that can be auto-detected (hostId, iroh binary, ticket, etc.) need no manual entry.

**Option 2**: write `cordis.patch.yml` directly (all fields in the [technical reference](docs/TECHNICAL.en.md)). Below is a **recommended config you can copy as-is** (each field tagged with the linking rule; secrets are left blank or read from env — never commit them):

```yaml
- id: federation-panel
  config:
    # [UNIQUE per node] node ID, must differ on every host
    peerId: dsh-uos
    # [LOCAL ONLY] listen port 43010; different per instance on one host; blank/0 = default
    listenPort: 43010
    listenHost: 0.0.0.0          # 0.0.0.0 = all NICs; use 127.0.0.1 for loopback debugging
    # [MATCH BOTH] transport: direct(TCP) / iroh(P2P tunnel) / mesh(full mesh)
    transportMode: iroh
    # [MATCH BOTH] discovery: private Git repo exchanges tickets, auto-discovers peers behind NAT
    rendezvousBackend: git
    gitPlatform: gitee
    gitOwner: westanke            # change to your own repo owner
    gitRepo: federation-RENDEZVOUS # change to your own private repo name
    gitToken: ''                  # [LOCAL CREDENTIAL] Gitee personal token: leave blank to use env DSH_FED_GIT_TOKEN, never write it in the file
    # [LOCAL ONLY] working directory for dispatched sessions; blank = host default (use your usual DSH workspace)
    cwd: /media/wangke/OFFICE/workspace
    # [LOCAL ONLY] persist dispatch logs for troubleshooting; blank = no persistence
    invokeStoreDir: var/federation-invoke
    auditLogDir: var/federation-audit
    # [LOCAL ONLY] default model fallback chain: 1st is primary, falls back in order on failure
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

**Secrets** (none of these go in `cordis.patch.yml`):
- `gitToken`: leave blank to read env `DSH_FED_GIT_TOKEN` (or fill it in the panel — it is never echoed back in plaintext).
- `authToken` / `rendezvousToken` / `sharedSecret`: must match on both ends; blank disables the corresponding encryption. To enable, fill them in the panel.

**Linking rules** (also shown at the top of the panel):
- Unique per host: `peerId`.
- Must match on both ends: `transportMode`, discovery (`rendezvousBackend` / `gitPlatform` / `gitOwner` / `gitRepo`), `authToken`.
- Local only: port, peer lists (`allowedPeers` blank = accept all), working directory, model chain.
- Each end fills its own credential (Git token) — do not copy it between hosts.

Once configured, go back to the Federation Network tab; when the peer shows up you can dispatch work. A `peerId` is required to enable.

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
