![Federation Network tab on the plugins page](preview.svg)

A standalone "Federation Network" tab is registered on the DSH plugins page (root scope, not tied to session switches): a status dot + peer count and four sections (Task / Room / Files / Settings) laid out directly. List connected DSH nodes, pick one, enter a task, and click "Dispatch" to have the remote DSH agent really execute it; results show in the panel.

When the federation daemon is unconfigured (missing peerId/listenPort), the panel shows "not enabled" and no fake nodes.

> **Why the entry is a plugins tab, with the status capsule in the overlay**: the entry used to be injected into the session-scoped `conversation.composer.dock` slot; when a new session rebuilt that slot's declaration, the plugin's entry was lost, so "new sessions had no federation entry". The full panel now lives in the root-scoped `plugins.tab`, and a status-only capsule (status dot + peer count) lives in the equally root-scoped `shell.overlay` floating layer; both are declared once for the app's lifetime and unaffected by session switches.

Configuration is in the [technical reference](TECHNICAL.en.md) under "Configuration": each side sets peerId/listenPort, lists the other in allowedPeers, one side sets dialHost/dialPort, and specifies the local provider/model for remote tasks.
