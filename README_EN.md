# dsh-federation

Federation plugin for DSH: **connect multiple DSH servers into one network so they can dispatch work to each other, exchange messages, and transfer files.** Self-contained — no dependency on `dsh-remote-bridge`.

## Features

- **Federation daemon**: `hello` handshake builds a peer registry (identity by `peerId`, not IP), point-to-point dispatch (`invoke` with streaming receipts), and room broadcasts.
- **Real transport**: NDJSON over TCP, `allowedPeers` whitelist bound to identity, partial/coalesced packet framing, oversized-frame disconnect.
- **Real agent executor**: tasks from remote peers are actually executed by the local DSH agent (`ctx.agentLoop`); assistant text flows back. Failures return fixed codes only — never host paths.
- **Panel**: a compact capsule under the input shows peer count/status; click for a popover with peer list, dispatch form, and result. Same-origin REST `/federation/peers`, `/federation/invoke`.
- **Reliability**: end-to-end invoke timeout, bounded inbound dedup, peer heartbeat and offline eviction; room broadcast REST + panel tab.
- **Multi-host mesh**: 3+ nodes interconnect, auto-discover/connect/evict; serve restart auto-takeover; room messages persisted for replay; direct TCP end-to-end encryption.
- **Dispatch enhancements**: task cancel (`invoke-cancel` frame + `AbortSignal` propagation), SSE streaming dispatch, batch dispatch, persisted history, one-stop health diagnostics. Panel supports live streaming text and a Cancel button.
- **Hardening**: security audit log (rejected hello / malformed frames / denied dispatch / cancel / timeout), capability-level ACL, offline task queue (auto-flush on reconnect), config diagnostics, CLI `cli.mjs`.
- **Context & model**: dispatch can carry `sessionId` to resume a session and `context` history messages (bounded injection); the default model can be changed at runtime via `POST /federation/model`, with per-dispatch `params.model/provider/reasoningEffort` overrides.
- **Cross-host file transfer**: `file-offer`/`file-chunk`/`file-done` frames move bytes in chunks, SHA-256 verified before commit; REST upload/list/download/delete and a panel "Files" tab.

## Configuration

Two ways to configure, both reload the plugin (daemon rebuilds with the new config, no kernel restart):

1. **Panel settings (recommended)**: open the "Federation Network" capsule below the input box → "Settings" tab. Only the fields that must be filled by hand are listed (peer ID / port / bind host / transport mode / whitelist / shared secret / rendezvous mode). Auto-derivable items — `hostId`, `gitToken`, `irohBinary`, `irohTicket`, default model — are shown read-only with their source, not in the form; secret inputs are password fields and only report "set or not" (no plaintext). Saving writes back to the profile patch via DSH's `configEditor`.
2. **Manual patch**: override the `federation-panel` `config` in DSH's `cordis.patch.yml`:

```yaml
- id: federation-panel
  config:
    peerId: peer-a          # unique local identity
    name: DSH-A
    listenPort: 43010       # local TCP listen port
    allowedPeers: [peer-b]  # remote whitelist (empty = reject all)
    dialHost: ''            # active dial target (one side is enough)
    dialPort: 0
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: low
    cwd: ''
    timeoutMs: 90000
    invokeStoreDir: ''      # dispatch history: directory = JSONL on disk; empty = memory only
    invokeMaxLines: 1000
    auditLogDir: ''         # audit: directory = persisted; empty = disabled
    queueOffline: false     # true = queue when target offline, flush on reconnect
    peerCapabilities: {}    # e.g. { peer-b: [agent, echo], peer-c: [] }
    fileTransferDir: 'federation-files'  # receive directory; empty = disabled (never /tmp)
    fileTransferMaxBytes: 8388608        # 8MB per file
    fileTransferChunkBytes: 24576        # 24KB per chunk (32KB base64, under the 64KB frame cap)
```

Enabled only when both `peerId` and `listenPort` are set; otherwise the panel shows "not enabled". Give each side a different `peerId`/`listenPort`, list each other in `allowedPeers`, and set `dialHost`/`dialPort` on one side.

`transportMode` has three values: `direct` (default, direct TCP), `iroh` (iroh-serve tunnel), `mesh` (full mesh). Auth is unified via `authToken`: required for `direct` on non-loopback listens and for `iroh`.

## iroh integration (cross-subnet NAT)

iroh-serve is a pure TCP tunnel — it only moves bytes and never touches federation NDJSON, so daemon / executor / `LocalTcpTransport` need no changes; only the transport layer swaps.

1. Binary: set `irohBinary` or env `IROH_SERVE_BIN` to `iroh-serve`. A working native build on this machine is `../dsh-remote-bridge/iroh-serve/target/release/iroh-serve`; the prebuilt linux-amd64 under `artifacts/iroh-serve/` needs GLIBC ≥ 2.29 and fails on GLIBC 2.28 — don't use it as the default.
2. **serve side**: `transportMode: iroh`, `irohRole: serve`, `peerId`, `listenPort`, `allowedPeers`, `authToken`. Get `ticket` from same-origin `GET /federation/iroh-ticket` or the `ticket ready` log line.
3. **dial side**: `transportMode: iroh`, `irohRole: dial`, `irohTicket` = that ticket, same `allowedPeers`/`authToken`; `irohLocalPort` may stay 0 (auto-pick).
4. Optional `irohRelayMode: ap` for the n0 Asia-Pacific public relay (ticket generation ≈10s measured); `custom` + `irohRelayUrl` for a self-hosted relay; leave empty for the binary default (fastest on same-host/same-LAN).

Verify: `IROH_SERVE_BIN=<path> node test/iroh.mjs` — two real daemons complete a dispatch loop through the iroh tunnel with token auth. The iroh tunnel already encrypts end-to-end; `authToken` remains for federation-layer `peerId` binding.

### How hosts and tickets find each other

Two separate layers:

1. **Host identity**: established by the federation `hello` handshake — both sides report `peerId / name / capabilities`, no IP dependency. Config only needs `allowedPeers` to list the other side's `peerId`.
2. **Ticket exchange**: the serve side produces the ticket but sits behind NAT with no inbound address, so the dial side cannot reach its REST. A **rendezvous host reachable by both** relays it:

```bash
# on the rendezvous host (public VPS or jump box):
node host/rendezvous-server.js --port 44000 --networks '{"team-a":"shared-secret"}'
```

Both sides configure the same `rendezvousUrl / rendezvousNetwork / rendezvousToken`:

- **serve**: `irohRole: serve`, announces its ticket automatically and renews at TTL/2; no need to set `irohTicket`.
- **dial**: `irohRole: dial`, leave `irohTicket` **empty**, long-poll the rendezvous service and dial on discovery.

`network` is the room code and `token` is the shared secret; both must match to see each other's ticket. Put an HTTPS reverse proxy in front of the rendezvous service in production; never paste tokens/tickets into public text.

Verify: `node test/rendezvous.mjs`.

### Private Git repo as rendezvous (no always-on service)

All three platforms support it, plus key-based login and automatic private-repo creation:

| Platform | `gitPlatform` | API base | token source |
|---|---|---|---|
| Gitee | `gitee` (default) | `gitee.com/api/v5` | `GITEE_TOKEN` / `gitToken` / dsh-git tokens.conf |
| AtomGit | `atomgit` | `atomgit.com/api/v5` | `ATOMGIT_TOKEN` / same |
| GitHub | `github` | `api.github.com` | `GITHUB_TOKEN` / same |

Set `rendezvousBackend: git`, `gitPlatform`, `gitOwner`, `gitRepo` (default `federation-RENDEZVOUS`). The private repo is created automatically (`private: true`) if missing.

Each host writes its ticket to `tickets/<hostId>.json`; when `hostId` is empty it is derived from hardware (`/etc/machine-id` → DMI UUID → MAC+hostname, first 12 SHA-256 hex chars), stable across restarts and IP changes.

**Rate limiting (implemented)**: dial discovery polls every 30s ±20% jitter (24–36s) and stops on discovery; serve heartbeat every 120s (TTL 300s, 2.5× margin), skipping writes when unchanged; exponential backoff 30→60→120→300s with jitter; honors `X-RateLimit-Remaining` (<50 doubles the interval) and `Retry-After` on 403/429. Typical load: ~135 requests/hour for two hosts, far below the 5000/hour quota.

Verify: `node test/git-rendezvous.mjs`.

## Reliability and room broadcast

- **invoke timeout**: `config.timeoutMs` (default 90000) drives both the executor (`whenIdle` returns `timeout`) and the daemon pending entry — a stuck remote no longer leaves the panel spinning forever.
- **bounded inbound dedup**: `seenInbound` is a TTL+capped Map (`seenInboundMax` default 4096), not an unbounded Set.
- **peer heartbeat**: daemon broadcasts `hello` every `heartbeatMs` (default 30s); any valid frame refreshes `lastSeen`; `peers()` filters nodes unseen for `peerTtlMs` (default 90s).
- **room broadcast**: `POST /federation/room/send` (`roomId`/`text`/optional `target`), `GET /federation/room/messages`; panel "Room" tab broadcasts or sends to one peer and lists messages (ring buffer of 200).

Verify: `node test/reliability.mjs`.

## Multi-host mesh / auto-takeover / persistence / encryption

- **mesh** (`transportMode: mesh`): every node runs serve, discovers others via rendezvous, and dials dynamically; `meshPollMs` controls discovery. For 3+ full-mesh nodes. Verify: `node test/mesh.mjs`.
- **auto-takeover**: the dial side detects target loss via daemon heartbeat, rediscovers a new ticket via rendezvous and rebuilds the tunnel (works when serve restarts with a new ticket). `autoReconnect/peerDownMs/reconnectBackoffMs` tunable. Verify: `node test/reconnect.mjs`.
- **room persistence**: `roomStoreDir` enables JSONL persistence (`roomMaxLines` cap); `GET /federation/room/messages?replay=1` replays, `GET /federation/room/rooms` lists rooms. Verify: `node test/room-store.mjs`.
- **end-to-end encryption**: set the same `sharedSecret` on both direct-mode peers for AES-256-GCM (`FED1.` wire format, compatible with plaintext); iroh encrypts natively, no need for this. Verify: `node test/encryption.mjs`.

## Dispatch enhancements: cancel / stream / history / batch / health

All endpoints are same-origin under `/federation/`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/federation/invoke` | plain dispatch, one-shot full result |
| POST | `/federation/invoke/stream` | SSE: `start` (with callId) → `chunk`* → `done` |
| POST | `/federation/invoke/cancel` | `{callId}` cancels an in-flight dispatch; local resolves `cancelled` immediately and tells the peer to abort |
| POST | `/federation/invoke/batch` | `{targets:[…], capability, params}` concurrent dispatch, independently settled |
| GET | `/federation/invoke/history?limit=&direction=&target=&status=` | history (newest first) + stats; memory-only when `invokeStoreDir` is empty |
| GET | `/federation/health` | transport/peer/rendezvous/task/room status + uptime + history stats |
| GET | `/federation/config` | settings-panel read: editable fields + whether secrets are set (no plaintext) + auto-derived item sources |
| POST | `/federation/config/save` | settings-panel write: whitelist validation then configEditor write-back; unknown fields/invalid values rejected, no editor → explicit refusal |

- **Cancel semantics**: the initiator's pending resolves immediately to `{ok:false, code:'cancelled'}` and sends an `invoke-cancel` frame; the remote daemon uses `AbortController` to abort the executor (which returns `cancelled` and tries to stop the underlying agent); no chunks are sent after cancellation. A repeated cancel returns 404.
- **Stream semantics**: `start` carries the real `callId` for cancel; each `chunk` is `text`; `done` carries `{ok, code?, text, callId}`; on cancel, `done.code='cancelled'`.
- **History semantics**: both outbound and inbound are recorded (`callId/direction/target/capability/startedAt/endedAt/durationMs/status/code/prompt/text`), prompt truncated to 500 chars and text to 2000; empty `invokeStoreDir` means process-local only.

Verify: `node test/enhancements.mjs`.

## Hardening: audit / ACL / offline queue / diagnostics / CLI

| Method | Path | Purpose |
|---|---|---|
| GET | `/federation/audit?limit=&event=&peer=` | security audit events (newest first) + per-event stats |
| GET | `/federation/diagnostics` | config checkup, each item `ok/warn/error` + fix hint, returns `healthy/errors/warnings` |

- **Audit**: `auditLogDir` enables JSONL persistence of `hello-bad-token`, `hello-unlisted`, `frame-invalid`, `cipher-reject`, `invoke-denied-peer`, `invoke-denied-capability`, `invoke-cancelled`, `invoke-timeout`. Events and facts only — no tokens/secrets/full prompts.
- **Capability ACL**: `peerCapabilities` restricts capabilities per peerId. Unlisted peers are unrestricted (backward compatible); an explicit empty array denies all; enforced both outbound and inbound, with denials audited.
- **Offline queue**: with `queueOffline: true`, dispatch to an offline peer is queued with the promise pending; on the peer's next `hello` the queue flushes; on timeout it settles as `{ok:false, code:'timeout', queued:true}`. Cancel works too (queued cancels audited separately).
- **CLI**: `node cli.mjs [--base http://HOST:PORT] <command>` — `status/peers/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket`. `--base` defaults to `DSH_BASE`, then `http://127.0.0.1:3090`.

Verify: `node test/hardening.mjs`.

## Session context and default model

Dispatch `params` supports:

- `sessionId`: reuse one agent session (safe charset `[A-Za-z0-9_-]{1,128}`, invalid values fall back to a fresh UUID) so kernel-side multi-turn history takes effect;
- `context`: explicit history array (`string` or `{role,text|content}`), last 20 messages at most, 2000 chars per item, 16000 chars total, injected as "previous conversation context … current task …";
- `model` / `provider` / `reasoningEffort`: one-shot override, global default unchanged.

Defaults come from config `provider/model/reasoningEffort` (empty = host default) and can be changed at runtime:

| Method | Path | Purpose |
|---|---|---|
| GET | `/federation/model` | show current default model |
| POST | `/federation/model` | `{provider?, model?, reasoningEffort?}` change default without reloading the plugin |

Dispatch results (including SSE `done`) carry `sessionId/model/provider/reasoningEffort/contextChars/resumed`; the panel shows the session ID and model name. `/federation/diagnostics` has a `defaultModel` check item.

Verify: `node test/context.mjs`.

## Cross-host file / attachment transfer

No new port: reuse the federation transport's `file-*` frames — sender `file-offer` (name/size/sha256/chunk count) → `file-chunk`* (base64, 24KB raw per chunk) → receiver verifies SHA-256 and commits → `file-done`. `file-cancel` aborts an in-flight transfer.

| Method | Path | Purpose |
|---|---|---|
| POST | `/federation/file/send` | `{target, path}` read a local file (large files use this); or `{target, name, content}` small base64 content (64KB request cap) |
| GET | `/federation/file/list` | received files (name/size/sha256/source/time); source metadata in `manifest.json`, readable after restart |
| GET | `/federation/file/download?name=` | download a received file (binary) |
| POST | `/federation/file/cancel` | `{transferId}` cancel an in-flight transfer |
| POST | `/federation/file/remove` | `{name}` delete a received file and its manifest entry |

- **Security**: filenames reject any path separator and `..` (Chinese names allowed), 8MB cap by default (configurable), chunks keep each frame under 64KB, receiver only accepts the peer bound to the offer, manifest capped at 200 entries; failures return fixed codes (`invalid-params` / `payload-too-large` / `checksum-mismatch` / `timeout` / `cancelled` / `runtime-error`) and never echo host paths.
- **Panel**: a "Files" tab in the capsule popover — pick a target node, enter a local path, list received files (download/delete).
- **CLI**: `node cli.mjs file list` / `file send TARGET PATH` / `file remove NAME`.

Verify: `node test/file-transfer.mjs`.

## Architecture (why self-contained)

Federation used to live inside `dsh-remote-bridge` (on the `/ws/mobile` frame family). This plugin pulls it into a standalone project:

| Layer | File | Responsibility |
|---|---|---|
| assembly | `index.js` | apply: start daemon/transport/executor, register REST, clean up via `ctx.effect` |
| executor | `host/executor.js` | run real agents via `ctx.agentLoop`, no bridge facilities |
| daemon | `host/daemon.js` | state machine: hello/peers/invoke/room, bounded inbound dedup + fixed codes |
| transport | `host/local-transport.js` / `host/transport.js` | real TCP + NDJSON codec |
| iroh tunnel | `host/iroh-tunnel.js` / `host/iroh-transport.js` | iroh-serve subprocess + ticket pairing + local forwarding |
| rendezvous | `host/rendezvous-server.js` / `host/rendezvous-client.js` | third-party register/query, ticket exchange behind NAT |
| Git rendezvous | `host/git-rendezvous.js` / `host/host-id.js` | three-platform private repo exchange + hardware ID + auto-create + backoff |
| history | `host/invoke-store.js` | JSONL persistence/filter/stats, both directions |
| audit | `host/audit-log.js` | reject/malformed/cancel/timeout events persisted, no credentials |
| file transfer | `host/file-transfer.js` | file-* frames chunk/base64/SHA-256/safe commit/manifest |
| panel | `client.js` | React capsule + popover, same-origin fetch |
| CLI | `cli.mjs` | status/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket |

`inject: ['webServer', 'agentLoop']` is the only host dependency — both are DSH kernel services, not the bridge.

## Verification status (2026-12-20)

- **Plugin load**: two isolated instances (each with its own DSH_HOME) loaded the plugin successfully — logs show `listening 127.0.0.1:43010/43011`, bidirectional hello, `bound socket to peer`, `daemon ready`; REST routes registered with no errors.
- **In-process e2e** (`test/e2e.mjs`): two daemons + real TCP + stub agentLoop, `A dispatches → B executes → text returns` PASS, chunks match the final text.
- **Real agent**: earlier isolated-instance test with `deepseek-official/deepseek-flash` returned real text (`FED-AGENT-OK`); this plugin's executor uses the same agentLoop chain (stub-verified wiring after migration).
- **Static**: all JS passes `node --check`; package.json parses, `files` matches disk, no runtime bridge dependency.
- **Enhancements** (`test/enhancements.mjs`): cancel / SSE / history / batch / health all pass.
- **Hardening** (`test/hardening.mjs`): audit / ACL / offline queue / diagnostics / CLI all pass.
- **Context & model** (`test/context.mjs`): session resume / history injection / runtime default change / one-shot override / diagnostics all pass.
- **File transfer** (`test/file-transfer.mjs`): chunking / checksum / commit / REST CRUD / cancel / ACL all pass.
- **Panel settings** (`test/config-settings.mjs`): config endpoint whitelist / invalid-value rejection / secrets not echoed / auto-source read-only display / configEditor persistence / client exposes only required fields — all pass.
- **All 16 e2e suites pass with EXIT=0** (bugfix-regressions, config-settings, context, e2e, encryption, enhancements, file-transfer, git-rendezvous, hardening, iroh, mesh, package-consistency, reconnect, reliability, rendezvous, room-store).
- **Not verified**: REST host auth is a browser signed-cookie flow; with no browser control, panel "Settings" tab rendering and save clicks were not verified in a real browser. Reported as-is, not faked with mocks.

## History (v0.2.0 skeleton)

The first version was an empty shell (`apply()` no-op), panel permanently showing "runtime not wired", used to prove the "write plugin → install → render" chain. Its visual language survives: status dot copied from the official `StateDot` (`data-state` + `currentColor` 6px core, `inset:20%`), capsule metrics aligned with `ConnectionIndicator` (28px/12px/500/18px/160ms), colors restricted to the `--dsw-alias-*` whitelist tokens.

## License

Original code; icon and preview are original SVGs.
