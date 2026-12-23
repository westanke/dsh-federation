# dsh-federation Technical Reference

Complete technical detail for developers and tooling. For the human-facing quick start see the root [README_EN.md](../README_EN.md). Protocol/implementation detail is in [DETAIL.md](DETAIL.md).

## Configuration

Override the `federation-panel` `config` in DSH's `cordis.patch.yml`. Any change reloads the plugin (daemon rebuilds with the new config, no kernel restart).

```yaml
- id: federation-panel
  config:
    peerId: peer-a          # unique local identity
    listenPort: 43010       # local TCP listen port; blank or 0 = default 43010 (non-common port)
    listenHost: '127.0.0.1' # bind address; 0.0.0.0 for cross-subnet
    allowedPeers: [peer-b]  # peers allowed to dispatch; empty = accept all (blocklist still applies)
    blockedPeers: []        # peers to reject; takes precedence over the allow list
    dialHost: ''            # active dial target (one side is enough)
    dialPort: 0
    transportMode: iroh     # direct | iroh | mesh; default iroh
    authToken: ''           # required for direct on non-loopback / iroh
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: low
    modelChain: []          # ordered fallback chain [{provider,model,reasoningEffort?}]; first model, next used automatically on failure; empty = single model / host default
    cwd: ''
    timeoutMs: 90000
    idempotencyDir: ''      # idem-key persistence dir; default var/federation-idem; only explicit 'none' disables
    invokeStoreDir: ''      # dispatch history; default var/federation-invoke; 'none' disables
    resultStoreDir: ''      # result table; default var/federation-results
    allowGuardDegradation: false  # fail closed for all scopes (incl. full) when tools.restrict/guard are absent; true opts out
    fileAuthRequired: true  # high-risk gate on inbound file-offer; explicit false disables
    idempotencyMaxLines: 1000
    idempotencyTtlMs: 600000
    permissionMode: default # default|auto|full-access|bypass; default = high-risk needs approval + timeout-reject
    peerPermissions: {}     # per-peer high-risk grant {peerId:{highRiskGranted:true}}
    approvalTimeoutMs: 30000 # approval timeout; expires to default-reject (unattended never hangs)
    invokeStoreDir: ''      # dispatch history: directory = JSONL on disk; empty = memory only
    invokeMaxLines: 1000
    resultStoreDir: ''      # background dispatch results: directory = persist JSON by callId; empty = default var/federation-results (restart-readable, full text via resultPath/read)
    auditLogDir: ''         # audit: directory = persisted; empty = disabled
    queueOffline: false     # true = queue when target offline, flush on reconnect
    peerCapabilities: {}    # e.g. { peer-b: [agent, echo], peer-c: [] }
    fileTransferDir: 'federation-files'  # receive directory; empty = disabled (never /tmp)
    fileTransferMaxBytes: 8388608        # 8MB per file
    fileTransferChunkBytes: 24576        # 24KB per chunk (32KB base64, under the 64KB frame cap)
```

Only `peerId` is required to enable the federation daemon — `listenPort` falls back to 43010 when blank or 0. Otherwise the panel shows "not enabled".

**Linking rules (the panel shows the same plain-language summary at the top of Settings):**

- **UNIQUE per host**: `peerId` (node identity); `name` is no longer hand-filled and defaults to `peerId`.
- **MATCH on both ends**: `authToken`, `transportMode`, `rendezvousBackend`, `rendezvousNetwork` (room/network code), `rendezvousToken`, `gitPlatform` and the Git repository.
- **LOCAL ONLY**: `listenPort` (different per instance on one host, may be the same on different hosts), `allowedPeers` / `blockedPeers`, `listenHost`.
- **LOCAL CREDENTIAL**: each host uses its own `gitToken`, as long as it can read/write the same private repo.

For `direct`, set `dialHost/dialPort` on one side. Auth is via `authToken`: required for `direct` on non-loopback listens and for `iroh`.

The panel "Settings" tab lists only the necessary fields (peer ID / port / bind host / transport mode / allow list / block list / shared secret / rendezvous mode); port, transport mode and rendezvous backend all have defaults. With `rendezvousBackend: git` (the default), the Git platform dropdown and the Git token paste field sit side by side (the token may also come from an env var / token file; empty means keep the current value). Each field hint is prefixed with `[UNIQUE]` / `[MATCH BOTH]` / `[LOCAL ONLY]` / `[LOCAL CREDENTIAL]`, and the full linking rules are shown at the top. Auto-derivable items — `hostId`, `irohBinary`, `irohTicket`, default model — are read-only with their source, not in the form; secret inputs are password fields that only report "set or not" (no plaintext); empty means keep the current value. Saving with iroh/mesh selected and no iroh-serve installed triggers the download automatically — no separate button press needed. The Save button is pinned at the top of the settings section (no scrolling to the bottom); it writes back to the profile patch via `configEditor` and triggers a reload, and gives an explicit message instead of silently disabling when no config editor is available.

## REST endpoints

All endpoints are same-origin under `/federation/`.

### Dispatch and config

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
| POST | `/federation/iroh/download` | race-download iroh-serve by platform/arch from AtomGit / Gitee / GitHub; cross-verify sha256, save to `var/iroh/`; returns winning source and path |

### Hardening

| Method | Path | Purpose |
|---|---|---|
| GET | `/federation/audit?limit=&event=&peer=` | security audit events (newest first) + per-event stats |
| GET | `/federation/diagnostics` | config checkup, each item `ok/warn/error` + fix hint, returns `healthy/errors/warnings` |

### Model and files

| Method | Path | Purpose |
|---|---|---|
| GET | `/federation/model` | show current default model + `modelChain` |
| POST | `/federation/model` | `{provider?, model?, reasoningEffort?}` change the single-model default without reloading the plugin |
| GET | `/federation/models` | available models grouped by provider (`modelController.catalog()` first, `llm` fallback); `available=false` when the optional service is absent so the panel falls back to manual entry. Registered before the daemon early-return, readable even when unconfigured |
| POST | `/federation/file/send` | `{target, path}` read a local file (large files use this); or `{target, name, content}` small base64 content (64KB request cap) |
| GET | `/federation/file/list` | received files (name/size/sha256/source/time); source metadata in `manifest.json`, readable after restart |
| GET | `/federation/file/download?name=` | download a received file (binary) |
| POST | `/federation/file/cancel` | `{transferId}` cancel an in-flight transfer |
| POST | `/federation/file/remove` | `{name}` delete a received file and its manifest entry |

### Room

| Method | Path | Purpose |
|---|---|---|
| POST | `/federation/room/send` | `{roomId, text, target?}` broadcast or send to one peer |
| GET | `/federation/room/messages?replay=` | room messages (ring buffer of 200; `replay=1` replays persisted) |
| GET | `/federation/room/rooms` | list all rooms |

### Smart team (local management plane, never synced across hosts)

| Method | Path | Purpose |
|---|---|---|
| GET | `/federation/team` | member role profiles (online peers + offline members with a saved role, with role/description/capabilities) |
| POST | `/federation/team` | `{id, role?, description?}` set role/responsibility, persisted to `var/federation-team.json` (override `teamStoreDir`) |
| DELETE | `/federation/team` | `{id}` clear the role profile |
| GET | `/federation/tasks?callId=&peer=&role=&status=` | task board merging in-flight `daemon.statusSnapshot()` with completed `asyncResults`, filtered by callId/peer/role/status |

## Semantics and rules

- **Cancel**: the initiator's pending resolves immediately to `{ok:false, code:'cancelled'}` and sends an `invoke-cancel` frame; the remote daemon aborts the executor with `AbortController`; no chunks after cancellation. A repeated cancel returns 404.
- **Stream**: `start` carries the real `callId`, each `chunk` is `text`, `done` carries `{ok, code?, text, callId}`; on cancel `done.code='cancelled'`.
- **History**: both outbound and inbound are recorded (`callId/direction/target/capability/startedAt/endedAt/durationMs/status/code/prompt/text`), prompt truncated to 500 chars and text to 2000.
- **Audit**: `auditLogDir` enables JSONL persistence of `hello-bad-token`, `hello-unlisted`, `frame-invalid`, `cipher-reject`, `invoke-denied-peer`, `invoke-denied-capability`, `invoke-cancelled`, `invoke-timeout`. Events and facts only — no tokens/secrets/full prompts.
- **Capability ACL**: `peerCapabilities` restricts capabilities per peerId. Unlisted peers are unrestricted (backward compatible); an explicit empty array denies all; enforced both outbound and inbound.
- **Offline queue**: with `queueOffline: true`, dispatch to an offline peer is queued with the promise pending; on the peer's next `hello` the queue flushes; on timeout it settles as `{ok:false, code:'timeout', queued:true}`.
- **Session context**: `params.sessionId` reuses an agent session (safe charset `[A-Za-z0-9_-]{1,128}`, invalid values fall back to a fresh UUID); `params.context` explicit history (`string` or `{role,text|content}`, last 20 / 2000 chars each / 16000 total); `params.model/provider/reasoningEffort` one-shot override. Results carry `sessionId/model/provider/reasoningEffort/contextChars/resumed`.
- **Model selection priority**: explicit one-shot `params.provider/model/reasoningEffort` > `modelChain` (ordered) > single-model `provider/model` > host default.
- **Model failure fallback**: with a non-empty `modelChain`, candidates are tried in order and the next is used **only on model-level failure** (`create` throws / `whenIdle` `runtime-error` / empty body); `timeout`, `cancelled`, explicit `sessionId` resume, and explicit params override **do not fall back**. Failed attempts emit nothing (no duplicate text); total failure returns the last fixed code (no host path leak). When a fallback happens the result carries `fallbackUsed: true` and `attemptedModels:[…]`. Without `modelChain`, behavior is unchanged (backward compatible).
- **Same-session model switch on fallback** (0.0.17): the whole fallback loop pins one sessionId. Once an agent exists, the kernel's `agent.model.select({provider, model, reasoningEffort})` switches the model in the current session and `followup` re-delivers the same task — **no re-`create`, no new session** (the kernel inserts a `[model changed: …]` notice and keeps history continuous). Only a `create` failure (no agent to reuse) re-creates under the same sessionId; older cores without `select` degrade to re-create and flag `degradedSelect`. Successful receipts carry `sameSession: true` and, when a switch occurred, `modelSwitches:[…]`. Regression: `test/model-fallback.mjs` asserts `create` runs once, `select` is recorded, and the sessionId stays identical throughout.
- **Session progress pull** (0.0.17): `invoke-status` / `invoke-status-resp` frames are a daemon-level pull — the dispatcher's daemon asks and the peer daemon answers straight from its in-flight table (bypassing the agent session, so a stuck agent still answers). The daemon keeps a `taskProgress` sidecar table (inbound/outbound/queued + recent chunk preview, cleared on finish/cancel/close); snapshots carry an ISO absolute `startedAt` + `elapsedMs` and never a host path. Entry points: `federation_status` tool, REST `/federation/status` (GET local snapshot / POST query a peer), CLI `progress [TARGET [CALLID]]`. Old peers ignoring the frame degrade to `timeout`; offline peers give `peer-not-found`. Capability token `status-v1` is add-only. Regression: `test/status.mjs`.
- **File transfer security**: reuses `file-*` frames — name/size/sha256/chunk-count offer → 24KB raw chunks (32KB base64, under 64KB/frame) → receiver verifies SHA-256 and commits. Filenames reject any path separator and `..` (Chinese names allowed), 8MB cap, receiver accepts only the peer bound to the offer, manifest capped at 200; failures return fixed codes (`invalid-params` / `payload-too-large` / `checksum-mismatch` / `timeout` / `cancelled` / `runtime-error`) and never echo host paths.
- **CLI**: `node cli.mjs [--base http://HOST:PORT] <command>` — `status/peers/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket`. `--base` defaults to `DSH_BASE`, then `http://127.0.0.1:3090`.

## Cross-subnet (iroh / rendezvous / Git)

iroh-serve is a pure TCP tunnel — it only moves bytes and never touches federation NDJSON; only the transport layer swaps.

- **Binary**: set `irohBinary` or env `IROH_SERVE_BIN` to `iroh-serve`. The prebuilt linux-amd64 under `artifacts/iroh-serve/` needs GLIBC ≥ 2.29.
- **Automatic iroh download**: with transport mode `iroh` / `mesh` (the default is iroh), saving triggers a server-side download when iroh-serve is not installed — a platform dropdown pre-selected to the current OS (5 platforms), a race across AtomGit / Gitee / GitHub (measured 0.43s / 3.78s / GitHub 60s timeout), sha256 cross-verified across all three mirrors before saving to `var/iroh/`. `resolveIrohBinary` then auto-detects it — no manual path entry. A manual download button remains in the panel. Per-source 20s timeout, 64MB cap; failures return fixed codes only, never host paths.
- **Full mesh (default when rendezvous is configured)**: with `transportMode: iroh` (default) and rendezvous configured (`rendezvousBackend: git` with a Git token, or `http` with all three fields), the node automatically runs full mesh: every host runs one serve (publishes its ticket) and discovers/dials **all** other hosts from rendezvous. Any two nodes are connected in both directions (A↔B, A↔C, B↔C); `meshPollMs` controls discovery. `irohRole` / `irohTicket` are no longer needed — every host is both server and client.
- **Static-ticket single link (no rendezvous)**: `transportMode: iroh` with `irohRole: serve` or `dial` and `irohTicket` = peer's ticket keeps the original single-link semantics. `irohLocalPort` may stay 0.
- **relay**: `irohRelayMode: ap` for the n0 Asia-Pacific public relay (ticket generation ≈10s); `custom` + `irohRelayUrl` for self-hosted; leave empty for the binary default.

Two NAT-ed hosts find each other in two layers: **host identity** via the `hello` handshake reporting `peerId/name/capabilities`, no IP dependency; **ticket** produced by the serve side and relayed through a rendezvous host reachable by both — run `node host/rendezvous-server.js --port 44000 --networks '{"team-a":"shared-secret"}'`, both sides set the same `rendezvousUrl/rendezvousNetwork/rendezvousToken`, serve auto-announces and dial auto-discovers via long-poll. `network` is the room code and `token` is the secret; both must match. Put an HTTPS reverse proxy in front of the rendezvous service in production.

Private Git repo as rendezvous: set `rendezvousBackend: git`, `gitPlatform` (gitee default / atomgit / github). `gitOwner` is no longer hand-filled — `GitRendezvousClient` resolves the login from the token via the platform `/user` endpoint (Gitee/AtomGit use `access_token` query, GitHub uses Bearer); `gitRepo` is fixed to `federation-RENDEZVOUS` and not editable. The private repo is created automatically if missing. Each host writes its ticket to `tickets/<hostId>.json`; `hostId` empty is derived from hardware (`/etc/machine-id` → DMI UUID → MAC+hostname, first 12 SHA-256 hex chars). Rate limiting: dial every 30s ±20% jitter, serve heartbeat 120s (TTL 300s), exponential backoff 30→60→120→300s, honors `X-RateLimit-Remaining` and `Retry-After`; ~135 requests/hour for two hosts.

## Reliability / mesh / encryption

- **invoke timeout**: `config.timeoutMs` (default 90000) drives the local pending entry and the local inbound executor; the per-call `timeoutMs` (1000-3600000) from `federation_dispatch` is now carried on the `invoke` frame to update the peer's `deadline.ms` (0.0.28 fix for local-only waiting). In-flight tasks can be extended with `federation_extend {target, callId, extendMs}` via `invoke-extend` (capability `extend-v1`, <=3600000ms per call, <=5 extensions, <=30 minutes total); `federation_status {followMs}` returns a progress timeline (`chunkCount`/`deadlineMs`/`remainingMs`). Old peers ignore the new fields and fall back to defaults.
- **Generic local bootstrap** (0.0.28): `bootstrapLocalEnvironment()` in `host/environment.js` probes runtimes and entry points by `process.platform`, caches to local `var/federation-env.json`, and injects a hint into `fed-` sessions; `hello` only reports boolean `bootstrapReady`, with no hardcoded hostnames, drive letters, paths or ports (constitution §1.3).
- **bounded inbound dedup**: `seenInbound` is a TTL+capped Map (`seenInboundMax` default 4096).
- **peer heartbeat**: daemon broadcasts `hello` every `heartbeatMs` (default 30s); `peers()` filters nodes unseen for `peerTtlMs` (default 90s).
- **mesh**: `transportMode: mesh` or `iroh` + rendezvous (default) both run full mesh — each node serves and dials every discovered peer; `meshPollMs` controls discovery.
- **auto-takeover**: the dial side detects target loss via heartbeat, rediscovers a new ticket via rendezvous and rebuilds the tunnel; `autoReconnect/peerDownMs/reconnectBackoffMs` tunable.
- **room persistence**: `roomStoreDir` enables JSONL persistence, `roomMaxLines` cap.
- **end-to-end encryption**: set the same `sharedSecret` on both direct-mode peers for AES-256-GCM (`FED1.` wire format, compatible with plaintext); iroh encrypts natively.

## Architecture

Federation used to live inside `dsh-remote-bridge` (on the `/ws/mobile` frame family). This plugin pulls it into a standalone project; `inject: ['webServer', 'agentLoop']` is the only host dependency (both DSH kernel services, not the bridge).

| Layer | File | Responsibility |
|---|---|---|
| assembly | `index.js` | apply: start daemon/transport/executor, register REST + `systemPrompt.section` (peer roster) + `federation_dispatch` tool, clean up via `ctx.effect` |
| executor | `host/executor.js` | run real agents via `ctx.agentLoop`, no bridge facilities |
| serial queue | `host/target-queue.js` | bounded per-target queue factory shared by daemon inbound/outbound, covering all dispatch entries |
| daemon | `host/daemon.js` | state machine: hello/peers/invoke/room, bounded inbound dedup + fixed codes |
| idempotency | `host/idempotency.js` | `idempotencyKey` dedup for inbound invoke; success AND failure persisted, JSONL (borrowed from ds-harness-remote) |
| versioned capabilities | `host/capabilities.js` | `<capability>-vN` tokens (agent-v1/dispatch-guard-v1...) only add, never rename; hello advertise + pre-dispatch negotiation, bare names backward-compatible |
| runtime permissions | `host/permission.js` | default/auto/full-access/bypass tiers; high-risk gate; default awaits approval with timeout-reject (unattended never hangs) |
| environment | `host/environment.js` | collect os/arch/language/runtime + available tool names (adb/hdc etc.), reported in hello; no IP/token/path collected |
| transport | `host/local-transport.js` / `host/transport.js` | real TCP + NDJSON codec |
| iroh tunnel | `host/iroh-tunnel.js` / `host/iroh-transport.js` | iroh-serve subprocess + ticket pairing + local forwarding |
| iroh download | `host/iroh-download.js` | platform→asset allowlist, three-mirror race, sha256 cross-verification, safe save to `var/iroh/` |
| rendezvous | `host/rendezvous-server.js` / `host/rendezvous-client.js` | third-party register/query, ticket exchange behind NAT |
| Git rendezvous | `host/git-rendezvous.js` / `host/host-id.js` | three-platform private repo exchange + hardware ID + auto-create + backoff |
| history | `host/invoke-store.js` | JSONL persistence/filter/stats, both directions |
| audit | `host/audit-log.js` | reject/malformed/cancel/timeout events persisted, no credentials |
| file transfer | `host/file-transfer.js` | file-* frames chunk/base64/SHA-256/safe commit/manifest |
| panel | `client.js` | React standalone plugins-page tab (root scope) + status capsule (two places) + `@` federation-peer source (inject into prompt / intercept dispatch), same-origin fetch |
| CLI | `cli.mjs` | status/health/diagnostics/invoke/stream/cancel/batch/room/history/audit/model/file/ticket |

## Verification status (2026-12-21)

- **Plugin load**: two isolated instances (each with its own DSH_HOME) loaded successfully — logs show `listening 127.0.0.1:43010/43011`, bidirectional hello, `bound socket to peer`, `daemon ready`; REST routes registered with no errors.
- **In-process e2e** (`test/e2e.mjs`): two daemons + real TCP + stub agentLoop, `A dispatches → B executes → text returns` PASS.
- **Real agent**: earlier isolated-instance test with `deepseek-official/deepseek-flash` returned real text (`FED-AGENT-OK`); stub-verified wiring after migration.
- **Static**: all JS passes `node --check`; package.json parses, `files` matches disk, no runtime bridge dependency.
- **Enhancements** (`test/enhancements.mjs`): cancel / SSE / history / batch / health all pass.
- **Hardening** (`test/hardening.mjs`): audit / ACL / offline queue / diagnostics / CLI all pass.
- **Context & model** (`test/context.mjs`): session resume / history injection / runtime default change / one-shot override / diagnostics all pass.
- **File transfer** (`test/file-transfer.mjs`): chunking / checksum / commit / REST CRUD / cancel / ACL all pass.
- **Panel settings** (`test/config-settings.mjs`): config endpoint whitelist / invalid-value rejection / secrets not echoed / auto-source read-only display / configEditor persistence / client exposes only required fields — all pass.
- **Unconfigured deadlock regression** (issue IL4GLZ): with no `peerId` configured, `/federation/config` still returns 200 + editable fields and the save route explicitly refuses (instead of 404), so the form is reachable from zero; config routes are independent of daemon readiness and the early-return branch no longer removes the config entry point.
- **Entry & status-capsule slot regression** (`test/entry-slot.mjs`): truly loads the client module definition and calls `apply`, asserting three injections — the `plugins.tab` full panel (root scope, id `dsh-federation`), the `conversation.input.left` compact capsule (id `dsh-federation-status`, before the model selector), and the `conversation.composer.dock` original capsule in the status bar below the input (id `dsh-federation-status-bar`), with a locale-following label thunk; static assertions confirm the old capsule shell / popover are gone. Prevents "new sessions have no entry / no status".
- **Owner-from-token** (`test/owner-from-token.mjs`): mock fetch asserts Gitee param / GitHub Bearer resolution, failure short-circuit without echoing the token, and skipping the request when an explicit owner is given. `configured` depends only on token+repo, not on resolution.
- **Settings fields simplified** (issue IL4H07): removed the hand-filled Git owner, fixed the repo name read-only; every editable field gains a usage hint and a default-value placeholder. `engines.dsh` widened to `>=0.3.0-rc.1 <0.4.0` (compatible with 0.3.0-rc.1 onward).
- **iroh binary download** (`test/iroh-download.mjs`): 5 platform mappings / sha256 parsing and filename match / three-mirror race (fastest wins) / reject disagreeing sha256 across mirrors (anti-poisoning) / degrade when one mirror is down / tampered or oversized payloads never saved / auto-detection after save. Real-network run: AtomGit won (5.7MB, 2s), saved sha256 matches the official release.
- **Defaults & peer policy** (issue IL4IK4 / `test/peer-policy.mjs`): blank or 0 port falls back to 43010, an empty allow list accepts all peers, the block list takes precedence, and `config` echoes the new `blockedPeers`. The hand-filled `name` field is gone (defaults to `peerId`); the panel shows the linking rules at the top and tags every field with `[UNIQUE]` / `[MATCH BOTH]` / `[LOCAL ONLY]` / `[LOCAL CREDENTIAL]`.
- **Peers in prompt + `@` dispatch** (`test/member-environment.mjs`): environment collection limited to os/arch/language/runtime + tool names (no IP/path/hostname), hello-reported env stored on peer and exposed via `/federation/peers`, `systemPrompt.section` (peer roster) + `federation_dispatch` tool registration, client `@` source (candidates/serialize/matchEnter source assertions).
- **Hard-inject rollback fix** (local issue record, `test/member-environment.mjs` + `test/entry-slot.mjs`): 0.0.9 put non-baseline `inputTriggers` in static inject, so on DSH 0.3.0-rc.3 the whole package failed to activate and rolled back to 0.0.7. Now client uses `inject:['slots']` + `ctx.inject(['inputTriggers'], …)`, Host uses `ctx.inject(['systemPrompt','tools'], …)` for dynamic waiting; assertions check static inject excludes inputTriggers and no optional-chain access to undeclared inject. Verified running version 0.3.0-rc.3 and no inputTriggers in the Client service catalog (`cordis_inspect`).
- **Default-model multi-select + fallback** (`test/model-fallback.mjs`, issue recorded locally because the Gitee token is expired): A's `create` throw / `whenIdle` runtime-error / empty body falls back in `modelChain` order to B; timeout / cancelled / explicit sessionId resume / explicit params override do not fall back; total failure returns a fixed code, failed attempts emit nothing; `/federation/models` groups by provider and returns `available=false` on absence; config echoes modelChain with whitelist validation. The model catalog uses the optional `ctx.get('modelController')` (falls back to `llm`), not static inject. Data source `ModelCatalog.groups` verified via `cordis_inspect` (0.3.0-rc.3). From 0.0.17: same-session switch assertions — on runtime-failure / empty-body fallback `create` runs once, `agent.model.select()` is recorded, and the sessionId stays identical; the create-failure edge re-creates under the same sessionId; receipts carry `sameSession: true` / `modelSwitches:[…]`.
- **Borrowed from ds-harness-remote** (`test/idempotency.mjs` / `capabilities.mjs` / `permission.mjs` / `security-assertions.mjs` / `fallback-reason.mjs` / `integration-new.mjs`): ① `IdempotencyStore` records success AND failure, persistable and replayable across restart; ② versioned capabilities `agent-v1` etc. only-add, hello-advertised + pre-dispatch negotiation; ③ runtime permission tiers + high-risk approval with timeout-reject (unattended never hangs); ④ 9 falsifiable security assertions each claimed by a test; ⑤ explainable `transportFallback={from,to,reason}` fixed code (offline → queue); ⑥ real-TCP integration verifies capability negotiation / idempotent replay / high-risk approval end-to-end. `test/integration-new.mjs` shows the callee must start before the dialer (reverse hangs).
- **Governance** (borrowed from dsh-remote-bridge §2.5 / §5): `package.json` adds a `check` script (node --check → npm test → npm pack --dry-run in one command); AGENTS.md adds §2.5 issue-first and §5 three-state wording; `test/package-consistency.mjs` adds TECHNICAL bilingual key-consistency check.
- **Session progress pull** (`test/status.mjs`, issue recorded locally, 0.0.17): daemon-level `invoke-status`/`invoke-status-resp` frames; the key assertion is that **the daemon answers progress even when the peer agent is stuck** (bypassing the agent session), with ISO absolute `startedAt` + `elapsedMs` and a recent chunk preview, callId filtering, peer-not-found / timeout degradation, and sidecar-table cleanup on completion; capability token `status-v1` is add-only. Three entry points: `federation_status` tool / REST `/federation/status` / CLI `progress`.
- **Loop-hazard audit and fixes** (issue recorded locally, 0.0.18): two read-only review agents plus line-by-line verification, fixing eight falsifiable problems. (1) An explicit sessionId bypassed the `fed-` guard — `executor.js` now forces the prefix and the tool guard is case-insensitive and fails closed, closing an A→B→A loop. (2) Silently dropping an inflight idempotent duplicate — `daemon.js` now parks the retry until the first execution settles and replays it (with wake on close), cutting a retry-starvation loop. (3) `degradedSelect` never disarmed the old agent's armed goal — `executor.js` now disarms before nulling, cutting goal-round-driver resumption. (4) FED_GUARD now forbids spawning a subagent (soft prompt constraint). (5) `federation_dispatch` gains `idempotencyKey`. (6) Settlement records replay absolute timestamps. (7) Reconnect changed from a fixed 1s to exponential backoff 250ms→30s. (8) Fixed `daemon.js`'s `this.options.logger` double-throw and the fake-green `reliability.mjs` assertion. Regression: `test/loop-guard.mjs` / `retry-inflight.mjs` / `goal-guard-degraded.mjs` / `idempotency.mjs`.
- **Dispatch bypass paths fully closed** (issue recorded locally, 0.0.19): the user quoted the 0.0.18 "known uncovered" note and said "continue". (1) Cross-node `via` chain: the `invoke` frame gains `via?: string[]` (add-only); an inbound frame containing this node's id is answered with the fixed code `loop-detected` and never executed, otherwise the node appends its id and passes the chain through the executor to `agent.federationVia` for the tool layer to forward. The `onEnvelope` invoke route must forward `framed.via`. (2) Subagent lineage guard: subscribe to the kernel `subagent/start` event (`id` → `parentSessionId`) to maintain a bounded lineage graph; the tool guard calls the pure function `isFederationDescendant(sessionId, header, parents)` (`host/loop-guard.js`), walking up to 16 hops and rejecting on any `fed-` match; before the event arrives, `header.origin === 'subagent'` plus `parentSession` is the fallback, and a missing sid fails closed. Regression: `test/loop-chain.mjs` / `test/loop-guard.mjs` (third-generation subagent / header fallback / fail-closed).
- **Dispatch constraints conditionally injected into the system prompt** (issue recorded locally, 0.0.21, `test/fed-guard-prompt.mjs`): `FED_GUARD` is exported at module scope from `host/executor.js` and shared with `index.js`; `federation-peers` (order 600) returns `''` for dispatch sessions while `federation-exec-guard` (order 590) returns `FED_GUARD`. Both reuse the tool layer's `isFederationDescendant(session?.id, session?.header, subagentParents)` — covering the dispatch root, multi-generation subagents, and the header fallback, and failing closed when `session` is absent. The executor's first-user-message prefix stays as a backup; all hard guards remain unchanged.
- **Remaining dispatch-constraint contradictions fixed** (issue recorded locally, 0.0.21, `test/fed-contradictions.mjs`): (1) agent-scoped hard guards on `agent.ctx` for dispatch agents — `tools.restrict({deny: FED_DENIED_TOOLS})` plus same-name `systemPrompt.section` overrides suppressing conflicting kernel guidance (`tool:goal` / `tool:schedule` / `tool:workflow` / `tool:ralph` / `tool:subagent` / `team:policy`), with zero impact on normal sessions; (2) neutral tool descriptions; (3) `@成员` `matchEnter` and REST `/federation/invoke` block `fed-` sessions and forward `via`; (4) failure receipts render absolute timestamps; (5) `cordis.patch.yml` defaults aligned to `iroh`/`git`; (6) leftover `name` / "room code" copy removed; (7) `decide()` documented as the inbound capability gate while local outbound `federation_file` relies on path whitelist / size / sha256.
- **Room list reads memory plus disk** (issue recorded locally, 0.0.22, `test/room-list.mjs`): `federation_room list` previously used `roomStore.read()` only, so with an empty `roomStoreDir` a successful `send` could not be listed. It now uses `readRoomMessages()` merging the in-memory buffer and disk, deduping on `(roomId, peerId, sequence, time)`; `/federation/room/rooms` includes memory-only rooms too.
- **Background dispatch and result retrieval** (issue recorded locally, 0.0.22, `test/background-dispatch.mjs`): `federation_dispatch` gains `wait?: boolean`; `wait:false` returns `{ok:true, status:'pending', callId}` immediately while `invoke()` settles in the background. Final results go into a bounded in-memory table (200 FIFO) read by the new `federation_result` tool; `federation_result` joins `federation_dispatch` in the dispatch-session deny list.
- **Team member management and task board** (issue recorded locally, unreleased 0.0.23, `test/team-management.mjs` + `test/team-ui-api.mjs`): `federation_team` persists peerId → `{role, description}` to `var/federation-team.json` (override `teamStoreDir`, bounded 64, never synced across hosts); `federation-peers` injects roles/responsibilities; `federation_tasks` merges in-flight `daemon.statusSnapshot()` with completed `asyncResults`, filtered by callId/peer/role/status. Both new tools join the dispatch-session deny list. The settings panel renders a "Smart team" card with role/responsibility editors and a task board; the composer input-left and composer-dock entries share a real `border-radius:999px` pill style with role badges and task board in the popover; local management plane adds `/federation/team` and `/federation/tasks`.
- **Full suite**: `npm run check` green, 46 e2e suites pass with EXIT=0 (audit-fixes, background-dispatch, bugfix-regressions, capabilities, config-settings, context, conversation-tools, cwd-meta, e2e, encryption, enhancements, entry-slot, fallback-reason, fed-contradictions, fed-guard-prompt, file-transfer, git-rendezvous, goal-guard-degraded, hardening, idempotency, integration-new, iroh, iroh-download, iroh-fullmesh, loop-chain, loop-guard, member-environment, mesh, model-fallback, owner-from-token, package-consistency, panel-ux, peer-policy, permission, receipt-time, reconnect, reliability, rendezvous, retry-inflight, room-list, room-store, security-assertions, settings-ui, status, team-management, team-ui-api).
- **Federation usability fixes (2026-12-22, 0.0.25)**: four classes fixed from real collaboration pain points. (1) File transfer: `file-transfer.list()` now includes absolute `path` per item, manifest dedups by name (latest wins), `federation_file` render shows path/received time. (2) Background results: `asyncResults` persists each result to `var/federation-results/<callId>.json` on settle (configurable `resultStoreDir`, callId safe-charset against path injection); `federation_result` gains `fullText`, each item carries `resultPath`, render drops `slice(0,200)` for a snippet + path. (3) Timeout semantics: `daemon.dispatch` accepts per-request `request.timeoutMs` (1000-3600000ms) overriding the 90s global, `federation_dispatch` adds a `timeoutMs` param passed through and stripped from agent params; timeouts marked `status:'timeout-pending'` and peer-not-found marked `peer-offline` (fixed codes unchanged), render advises "do not blindly redispatch". (4) FED_GUARD adds a soft rule "stay within task scope, no side effects beyond prompt"; `federation_status` description notes "agent finished ≠ file landed". New assertions in `test/file-transfer.mjs` / `test/background-dispatch.mjs` / `test/reliability.mjs` / `test/fed-contradictions.mjs`. `npm run check` green (46 e2e + pack gate, 77 PASS). Four local issue records (Gitee POST returned project or enterprise — token lacks issues write scope; not posted to Gitee).
- **Third batch of architecture improvements (2026-12-22, 0.0.26)**: additive fields only, no wire semantic change. `federation_dispatch` gains `attachments` (chunked pre-send, metadata-only in frame, `artifactRefs` in receipt), `acceptance` (structured JSON parsing), and `allowedEffects` (`read-only` dynamically denies write-class tools); `federation_result` can look up persisted results by `idempotencyKey`/`sessionId`; per-target serial queue `createTargetQueue` (dispatch tool layer only, REST batch concurrency preserved). Protocol/typedef in `docs/DETAIL.md` / `host/transport.js` / `host/types.js`; regression `test/third-batch.mjs`, `npm run check` green (78 PASS). Local issue record `调查报告/issue-本地留档-第三批架构改进-20261222.md`.
- **Second batch of tool capabilities (2026-12-22, 0.0.26)**: `federation_file` gains a read-only `read` action (reads received UTF-8 text ≤64KB by safe file name, returns `text`; oversize/non-text/missing return fixed codes); hello / peers env adds `dshVersion`, `pluginVersion`, `permissionMode`, `fedDeniedTools` (versions and tool names only, no paths/IP/tokens); `federation_dispatch` exposes optional `sessionId` passed through to `params.sessionId` to reuse the kernel's `fed-` session continuation. Regression in `test/conversation-tools.mjs` / `test/member-environment.mjs` / `test/background-dispatch.mjs`; `npm run check` green (77 PASS). Local issue record `调查报告/issue-本地留档-第二批工具能力补齐-20261222.md`.
- **Peer feedback guidance fixes (2026-12-22, 0.0.25)**: from `fed-exec-feedback-win10.md` (dsh-win10, 58 fed-* sessions), fixed remaining guidance issues via tool descriptions: `federation_file` description/path param now lists allowed roots (session cwd / configured default dir / file-transfer dir) and notes that paths such as Downloads/Desktop must be copied into cwd first even when absolute; `federation_dispatch` description adds long-task `wait:false` + `federation_status` polling, pre-dispatch state check, and a warning against concurrent dispatches to the same target (the kernel replaces/disposes in-flight sessions; plugin does not hard-reject to preserve the batch `['B','B']` semantics). Description-only; `npm run check` green (77 PASS). Local issue record `调查报告/issue-本地留档-win10反馈对照修复-20261222.md`.
- **Full reliability fixes (2026-12-22, 0.0.27 unreleased)**: seven core defects from the merged five-dispatch investigation. (1) HMR/unload in-flight settlement with `reload-interrupted` persisted; (2) idempotency/history/result stores default to `var/` on disk, every dispatch including `wait:true` timeouts enters the result table, `lateWatchers` + `invoke-reconcile` backfill late settlements; (3) serial queue moved to daemon inbound/outbound (REST batch to the same target now serializes; status/reconcile frames bypass the queue; full queue returns `busy`); (4) automatic `fed-` session resume plus cross-node task board (`invoke-results-query` index frame, `index.json` replay); (5) `acceptanceStrict` strict acceptance; (6) `profile-write` tiering and fail-closed execution guards; (7) `dispatch-v2`/`dispatch-v3` capability gate and dispatcher-clock normalization. New `host/target-queue.js`, four new frames (see `docs/DETAIL.md`), regression `test/reliability-fixes.mjs`; `npm run check` green.
- **0.0.28 post-release follow-up (released 2026-12-23)**: (1) `normalizeDispatcherClock` converts peer settlement timestamps to the dispatcher's clock on `onLateResult` and both `reconcile` backfill paths, preserving peer timestamps in `remoteStartedAt`/`remoteEndedAt`; (2) `allowGuardDegradation` enters the editable config whitelist and `/federation/diagnostics` gains a `dispatchGuard` check for `tools.restrict` fail-closed degradations; (3) default idempotency persistence is injected by the `index.js` assembly layer (daemon itself stays memory-only) to avoid cross-test `callId` replay pollution. Regression: `test/reliability-fixes.mjs` #8; `npm run check` green (47 e2e + pack, 91 PASS); released with 0.0.28.
- **Not verified**: REST host auth is a browser signed-cookie flow; with no browser control, the panel "Settings" tab rendering and save clicks were not verified in a real browser. Reported as-is, not faked with mocks.

- **0.0.29 security hardening and test-build compatibility removal (released 2026-12-23)**: dual-host audit fixes H1 inbound frame ownership, H2 peer-scoped idempotency keys, H3 read-only deny list, and M1/M2/M6/M7/M8 plus low-risk items; then per "test build, no backward compatibility", all compatibility carve-outs were removed: `FED2.` scrypt + per-frame HKDF key with per-connection replay window, `fileAuthRequired` default `true`, `full` scope fail-closed (`tools.restrict` → `tools.guard` fallback), and owner-filtered `invoke-results-query`. `npm run check` green (50 e2e + pack, 97 PASS). `FED2.` is not backward compatible; both peers must upgrade together.
- **0.0.30 review residuals R1–R12 (2026-12-23)**: per the win10 independent review, fixed R1 ticket redaction in `waitForLocalPort` exception path, R2 `profile-write` general code-execution deny, R3 64-hop `via` and REST chain origin, R4 `authToken` required in all cross-host modes plus re-hello verification, R5 one-shot CI header credential, R6/R7 rendezvous loopback/no-open-mode/Header+constant-time, R8 same-origin redirects and no path echo, R9 non-overwriting duplicate filenames and tightened file permissions, R10 sanitized audit/binary validation, R11 client reference escaping, R12 dynamic test binary discovery. `npm run check` green (50 e2e + pack, 99 PASS).
- **0.0.30 third local review H1/H2/M3–M6 (2026-12-23)**: H1 no frames (incl. `authToken`) are sent before peer authentication; the dialer now sends the first token-bearing hello. H2 `profile-write` deny list adds real kernel tool names `bash`/`pwsh`/`shell`/`exec`/`str_replace_editor`. M3 REST `/federation/invoke` resolves trusted `via` from a bounded session registry instead of `body.via`. M4 `IROH_SERVE_SHA256` mismatch fails closed with logger output. M5 `resultStoreDir='none'` disables disk writes and existing file permissions are tightened. M6 `tools.restrict` excludes PTC-reserved `run_code` while stacked `tools.guard` denies it at execution time. `npm run check` green (50 e2e + pack, 102 PASS). H1 changes the handshake order; both peers must upgrade together.
- **0.0.30 guard diagnostics and capability negotiation (2026-12-23)**: `/federation/diagnostics` `dispatchGuard` now reads in-process guard state and prints `reason` plus kernel `restrict`/`guard` probe results, eliminating false `ok` when `auditLogDir` is empty. hello advertises add-only `dispatch-guard-v1` based on kernel probing and supports dynamic rebroadcast; `dispatchGuardMissing` pre-rejects `unsupported-capability`. Fail-closed outcomes pass `detail` through `invoke-done`. Default M9 fail-closed is unchanged. Added `test/dispatch-guard-diagnostics.mjs` and updated `test/capabilities.mjs` + `test/team-management.mjs`; `npm run check` green (51 e2e + pack). Issue record `调查报告/issue-本地留档-派活守卫诊断与能力协商-20261223.md`. Both peers must upgrade together.
- **Security audit hardening (2026-12-23, 0.0.28 addendum)**: per the dual-host security review, H1 inbound frame ownership (reconcile/status/cancel accept only the requester's settlements and in-flight tasks, cross-peer returns `capability-forbidden` + audit), H2 peer-scoped idempotency keys (sha256), H3 read-only deny list extended with general code-execution tools, plus M1 non-loopback `authToken` requirement / constant-time compare / 8s handshake timeout, M2 no `via` truncation, M6 hello env sanitization, M7 ticket log redaction, M8 `blockedPeers` passthrough, and low-risk realpath/config source/loop-guard 64-hop alignment. New `test/security-hardening-20261223.mjs`; `npm run check` green. Local issue record `调查报告/issue-本地留档-20261223.md`.

## History

The first version was an empty shell (`apply()` no-op), panel permanently showing "runtime not wired", used to prove the "write plugin → install → render" chain. Its visual language survives: status dot copied from the official `StateDot` (`data-state` + `currentColor` 6px core, `inset:20%`), colors restricted to the `--dsw-alias-*` whitelist tokens.

The panel entry has since migrated: it used to inject into the session-scoped `conversation.composer.dock` (capsule + popover below the input), whose declaration rebuild on a new session dropped the plugin's entry; it now registers a standalone `plugins.tab` tab at root scope with four sections laid out directly, unaffected by session switches. Following the feedback "bring back the capsule, at least show the status", the status capsule now appears in two places per user request: a compact form (status dot + bare peer count, `dsh-federation-status`) in the composer tool row at `conversation.input.left` (before the model selector), and the original form (status dot + "Federation · N peers", `dsh-federation-status-bar`) in the status bar below the input at `conversation.composer.dock`. Both are session-scoped display-only components — a new-session rebuild may drop the number at worst, never the dispatch panel; the full panel entry is unaffected by session switches.
