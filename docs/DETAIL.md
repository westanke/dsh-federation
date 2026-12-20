![Federation Network tab on the plugins page](preview.svg)

A standalone "Federation Network" tab is registered on the DSH plugins page (root scope, not tied to session switches): a status dot + peer count and four sections (Task / Room / Files / Settings) laid out directly. List connected DSH nodes, pick one, enter a task, and click "Dispatch" to have the remote DSH agent really execute it; results show in the panel.

When the federation daemon is unconfigured (missing `peerId`), the panel shows "not enabled" and no fake nodes. A blank or 0 `listenPort` falls back to the default 43010 — no need to type it.

> **Why the entry is a plugins tab, with the status capsule in the overlay**: the entry used to be injected into the session-scoped `conversation.composer.dock` slot; when a new session rebuilt that slot's declaration, the plugin's entry was lost, so "new sessions had no federation entry". The full panel now lives in the root-scoped `plugins.tab`, and a status-only capsule (status dot + peer count) lives in the equally root-scoped `shell.overlay` floating layer; both are declared once for the app's lifetime and unaffected by session switches.

Configuration is in the [technical reference](TECHNICAL.en.md) under "Configuration": each host gets a unique `peerId`; fields that must match on both ends (shared token / transport mode / rendezvous backend / network code / Git platform and repo) are aligned; local-only fields (port / peer lists) are set per host; one side sets `dialHost/dialPort`, and each host specifies the local provider/model for remote tasks. The panel shows a plain-language "Linking rules" summary at the top and tags every field with `[UNIQUE]` / `[MATCH BOTH]` / `[LOCAL ONLY]` / `[LOCAL CREDENTIAL]`.

With `transportMode: iroh` (default) and rendezvous configured, the node runs full mesh: every host serves its ticket and dials **all** other discovered hosts, so any two nodes are connected in both directions (A↔B, A↔C, B↔C). `irohRole` and `irohTicket` are not needed — every host is both server and client. The static `serve`/`dial` single link is kept only when no rendezvous is configured.
