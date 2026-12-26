/**
 * 联邦编排面板 —— Client 半（真实数据版）。
 *
 * 作为插件页独立 tab（plugins.tab，root scope）注册，且**只保留设置页**：
 * 派活 / 房间 / 文件都由会话页承担（@成员派活、federation_dispatch/room/file 工具），
 * 人类不在插件页做这些操作。配置仍走同源 REST /federation/*，daemon 缺席时显示「未启用」。
 *
 * 外观严格对齐 DSH Web：StateDot 的 data-state 状态点、圆角胶囊、--dsw-alias-* 白名单 token。
 * 设置页顶部「智能团队」可视化：成员角色画像编辑（本机设置）+ 任务板（在途 + 已完成）。
 * 会话页入口：输入框工具行左侧胶囊（conversation.input.left）与输入框下方状态条胶囊
 * （conversation.composer.dock）统一胶囊样式，点开列节点/角色/任务板并快速派活。两者都是
 * session scope 槽位，丢失只影响快捷入口，@派活与工具在 root scope 注册、不受影响。
 */
window.__ModuleLoader__.load({
  id: 'dsh-federation',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const STRINGS = {
      en: {
        label: 'Federation', off: 'Not enabled', peers: 'peers', online: 'online',
        prompt: 'Task (send to peer agent)', send: 'Dispatch', sending: 'Running…',
        noPeers: 'No peers connected yet.',
        ok: 'ok', fail: 'failed',
        receiptStart: 'Started', receiptEnd: 'Finished', receiptElapsed: 'Took',
        saveReloadHint: 'Saving reloads the plugin.',
        capAgent: 'Task', capFile: 'File', capStatus: 'Status', capHello: 'Hello',
        capRoom: 'Room', capUnknown: 'cap',
        // 会话页可点击胶囊：查看在线节点 + 快速派活。
        capsuleOpen: 'Federated peers — click to view and dispatch',
        capsuleTitle: 'Online peers', capsuleHint: 'Pick a peer, type a task, dispatch. Or type @name in chat.',
        capsuleTask: 'Task to send to the peer agent',
        capsuleSendTitle: 'Quick dispatch', close: 'Close',
        capsuleBar: 'Team', tasks: 'tasks',
        teamTitle: 'Smart team', teamHint: 'Roles are local notes on this host; not synced across nodes.',
        teamRole: 'Role', teamRolePlaceholder: 'e.g. Windows build host',
        teamDesc: 'Responsibility', teamDescPlaceholder: 'What this member is good at',
        teamSet: 'Set', teamClear: 'Clear', teamNoRole: 'No role', teamOffline: 'offline',
        teamTasksTitle: 'Task board', teamTasksEmpty: 'No tasks yet.',
        teamFilterRole: 'Role', teamFilterStatus: 'Status',
        teamStatusRunning: 'Running', teamStatusOk: 'Done', teamStatusFailed: 'Failed',
        teamSaved: 'Role saved',
        tabSettings: 'Settings', settingsHint: 'Only required fields are listed. Auto-detected values need no entry.',
        // 联机规则：折叠头只放短标题，正文用三类清单（标签字段也有同款徽章）。
        settingsRulesTitle: 'Linking rules',
        rulesUnique: 'UNIQUE per node', rulesMatch: 'MATCH on both ends', rulesLocal: 'LOCAL ONLY',
        rulesUniqueItems: 'Node ID — must differ from every peer.',
        rulesMatchItems: 'Shared token, transport mode, rendezvous backend, Git platform & repo.',
        rulesLocalItems: 'Listen port and peer lists (port just needs to be free on this machine).',
        badgeUnique: 'Unique', badgeMatch: 'Match', badgeLocal: 'Local', badgeSecret: 'Credential',
        settingsAuto: 'Auto-detected', settingsFrom: 'source', settingsSet: 'set', settingsUnset: 'not set',
        settingsSave: 'Save', settingsSaved: 'Saved — reloading plugin…', settingsSaving: 'Saving…',
        settingsNoEditor: 'Settings cannot be saved in this profile (no config editor).',
        fPeerId: 'Node ID', fListenPort: 'Listen port', fListenHost: 'Bind address',
        fTransport: 'Transport', fAuthToken: 'Shared token', fAllowedPeers: 'Allowed peers (comma-separated)',
        fBlockedPeers: 'Blocked peers (comma-separated)',
        fRendezvousBackend: 'Rendezvous', fRendezvousUrl: 'Rendezvous URL', fRendezvousToken: 'Rendezvous token',
        fGitPlatform: 'Git platform', fGitOwner: 'Git owner', fGitRepo: 'Git repo',
        fHostId: 'Host ID', fGitToken: 'Git token', fIrohBinary: 'iroh binary', fIrohTicket: 'iroh ticket',
        fModel: 'Default model', fSecretHint: 'leave blank to keep current',
        fCwd: 'Working directory', hCwd: '[LOCAL ONLY] Directory for dispatched agent sessions. Empty = host default. Set to your usual DSH workspace so sessions are easy to find.',
        grpBasic: 'Basic', grpNetwork: 'Network & peers', grpRendezvous: 'Discovery', grpModel: 'Models & advanced',
        grpAuto: 'Auto-detected', settingsCompact: 'Expand a section to edit. Hover a label for details.',
        // 用途说明 + 默认值：每个可设置项一行小字，默认值写进 placeholder。
        hPeerId: '[UNIQUE] Node ID of this host; must differ from every peer.',
        hListenPort: '[LOCAL ONLY] Local TCP port. Leave blank or 0 = default 43010; only needs to be free on this machine.', dListenPort: '43010',
        hListenHost: 'Bind address. 127.0.0.1 = local only; 0.0.0.0 = all interfaces.',
        hTransport: '[MATCH BOTH] Transport mode: direct (TCP), iroh (P2P tunnel), mesh (full mesh).',
        hAllowedPeers: '[LOCAL ONLY] Peer IDs allowed to dispatch tasks; empty = accept all (unless blocked).',
        hBlockedPeers: '[LOCAL ONLY] Peer IDs to reject; takes precedence over the allow list.',
        hAuthToken: '[MATCH BOTH] Shared secret; blank keeps current. When unset, derived automatically from the private rendezvous token so both nodes match without manual entry.',
        hRendezvousBackend: '[MATCH BOTH] How nodes discover each other: http service or private git repo.',
        hRendezvousUrl: 'Base URL of the http rendezvous service.',
        hRendezvousToken: '[MATCH BOTH] Token for the http rendezvous service; both nodes must match. Leave blank to keep.',
        hGitPlatform: '[MATCH BOTH] Hosting platform of the private repo used for ticket exchange.',
        hGitRepo: 'Fixed private repo name for ticket exchange (not editable).',
        hGitToken: '[LOCAL CREDENTIAL] Each host uses its own Git token; both only need access to the same private repo. Leave blank to keep.',
        hHostId: 'Hardware-derived host identity; used to name the ticket file.',
        hIrohBinary: 'iroh executable; auto-detected from PATH.',
        irohDownload: 'iroh binary download',
        hIrohDownload: 'Auto-detects your OS; races AtomGit / Gitee / GitHub, verifies SHA-256, saves to var/iroh/. Used automatically after download.',
        irohPlatform: 'Platform', irohDownloadBtn: 'Download',
        irohDownloading: 'Downloading…', irohDownloaded: 'Downloaded from', irohInstalled: 'installed',
        hIrohTicket: 'P2P ticket; obtained from rendezvous when using iroh/mesh.',
        hModel: 'Default model for dispatched tasks; follows host default if unset.',
        // 默认模型回退链多选
        fModelChain: 'Default models (priority fallback)',
        hModelChain: '[LOCAL] Pick available models grouped by provider; order = fallback priority. First model is primary; if it fails, the next is used automatically. Empty = host default.',
        mcEmpty: 'No models selected — using single default / host default.',
        mcNoCatalog: 'Current host does not expose a model catalog; select models by editing provider/model in the config file.',
        mcUp: 'Move up', mcDown: 'Move down', mcRemove: 'Remove',
      },
      zh: {
        label: '联邦网络', off: '未启用', peers: '节点', online: '在线',
        prompt: '任务（发给对端 agent）', send: '派活', sending: '执行中…',
        noPeers: '暂无已连接节点。',
        ok: '完成', fail: '失败',
        receiptStart: '开始于', receiptEnd: '完成于', receiptElapsed: '耗时',
        saveReloadHint: '保存会重载插件，设置随后更新。',
        capAgent: '派活', capFile: '文件', capStatus: '进度', capHello: '握手',
        capRoom: '房间', capUnknown: '能力',
        // 会话页可点击胶囊：查看在线节点 + 快速派活。
        capsuleOpen: '联邦节点 — 点击查看并派活',
        capsuleTitle: '在线节点', capsuleHint: '选节点、填任务、派活；也可在会话里输入 @节点名 派活。',
        capsuleTask: '发给对端 agent 的任务',
        capsuleSendTitle: '快速派活', close: '关闭',
        capsuleBar: '团队', tasks: '任务',
        teamTitle: '智能团队', teamHint: '角色与职责是【本机设置】，不跨节点同步。',
        teamRole: '角色', teamRolePlaceholder: '如 Windows 构建机',
        teamDesc: '职责', teamDescPlaceholder: '擅长什么 / 负责什么',
        teamSet: '设置', teamClear: '清除', teamNoRole: '未设角色', teamOffline: '离线',
        teamTasksTitle: '任务板', teamTasksEmpty: '暂无任务。',
        teamFilterRole: '按角色', teamFilterStatus: '按状态',
        teamStatusRunning: '在途', teamStatusOk: '完成', teamStatusFailed: '失败',
        teamSaved: '角色已保存',
        tabSettings: '设置', settingsHint: '只列出必要的项；能自动获取的无需填写。',
        // 联机规则：折叠头只放短标题，正文用三类清单（标签字段也有同款徽章）。
        settingsRulesTitle: '联机规则',
        rulesUnique: '每台主机必须不同', rulesMatch: '两端必须一致', rulesLocal: '本机设置即可',
        rulesUniqueItems: '节点 ID —— 必须与其它节点都不同。',
        rulesMatchItems: '共享密钥、传输模式、会合方式、Git 平台与仓库。',
        rulesLocalItems: '监听端口和节点名单（端口只要本机不冲突）。',
        badgeUnique: '每台唯一', badgeMatch: '两端一致', badgeLocal: '本机设置', badgeSecret: '本机凭据',
        settingsAuto: '自动获取', settingsFrom: '来源', settingsSet: '已设置', settingsUnset: '未设置',
        settingsSave: '保存', settingsSaved: '已保存，正在重载插件…', settingsSaving: '保存中…',
        settingsNoEditor: '当前环境无法保存设置（无配置编辑器）。',
        fPeerId: '节点 ID', fListenPort: '监听端口', fListenHost: '绑定地址',
        fTransport: '传输模式', fAuthToken: '共享密钥', fAllowedPeers: '节点白名单（逗号分隔）',
        fBlockedPeers: '节点黑名单（逗号分隔）',
        fRendezvousBackend: '会合方式', fRendezvousUrl: '会合服务地址', fRendezvousToken: '会合令牌',
        fGitPlatform: 'Git 平台', fGitOwner: 'Git 所有者', fGitRepo: 'Git 仓库',
        fHostId: '主机 ID', fGitToken: 'Git 令牌', fIrohBinary: 'iroh 程序', fIrohTicket: 'iroh ticket',
        fModel: '默认模型', fSecretHint: '留空表示保持不变',
        fCwd: '工作目录', hCwd: '【本机设置】派活会话落在哪个目录。留空 = 跟随宿主默认；建议填你常用的 DSH 工作目录，会话更容易找到。',
        grpBasic: '基本', grpNetwork: '网络与节点', grpRendezvous: '会合发现', grpModel: '模型与高级',
        grpAuto: '自动获取', settingsCompact: '展开分组编辑；鼠标悬停字段名看说明。',
        // 用途说明 + 默认值：每个可设置项一行小字，默认值写进 placeholder。
        hPeerId: '【每台唯一】本主机的节点 ID，必须与其它节点都不同。',
        hListenPort: '【本机设置】联邦 daemon 的本地 TCP 端口；留空或 0 = 默认 43010（非常用端口）。同机多实例需各自不同。', dListenPort: '43010',
        hListenHost: '绑定地址。127.0.0.1 = 仅本机；0.0.0.0 = 所有网卡。',
        hTransport: '【两端一致】传输模式：direct（TCP）/ iroh（P2P 隧道）/ mesh（全互联）。互相通信的节点用同一模式。',
        hAllowedPeers: '【本机设置】允许派活的对端节点 ID，逗号分隔；留空 = 接收所有（黑名单仍生效）。',
        hBlockedPeers: '【本机设置】拒绝连接的节点 ID，逗号分隔；优先于白名单。',
        hAuthToken: '【两端一致】共享密钥，留空表示保持不变；未填时自动从私密会合 token 派生，两端无需手填。',
        hRendezvousBackend: '【两端一致】节点互相发现的方式：两端都用 git 或都用 http。',
        hRendezvousUrl: 'http 会合服务的地址。',
        hRendezvousToken: '【两端一致】http 会合服务的令牌，两端必须相同；留空表示保持不变。',
        hGitPlatform: '【两端一致】交换 ticket 所用私有仓库的托管平台，两端必须相同。',
        hGitRepo: '交换 ticket 用的固定私有仓库名（不可修改）。',
        hGitToken: '【本机凭据】每台主机用自己的 Git 令牌，只需能读写同一个私有仓库；留空表示维持原值。',
        hHostId: '硬件派生的主机身份，用于命名 ticket 文件。',
        hIrohBinary: 'iroh 可执行程序，从 PATH 自动探测。',
        irohDownload: 'iroh 程序下载',
        hIrohDownload: '自动识别系统，三源（AtomGit / Gitee / GitHub）竞速下载，SHA-256 校验后存到 var/iroh/，下载后自动启用。',
        irohPlatform: '平台', irohDownloadBtn: '下载',
        irohDownloading: '下载中…', irohDownloaded: '已从', irohInstalled: '已安装',
        hIrohTicket: 'P2P ticket；用 iroh/mesh 时从会合服务获取。',
        hModel: '派活使用的默认模型；不填则跟随宿主默认。',
        // 默认模型回退链多选
        fModelChain: '默认模型（按优先级回退）',
        hModelChain: '【本机设置】按提供商勾选可用模型；勾选顺序即回退顺序。第 1 个是主模型，它不可用时自动用后面的。留空则用宿主默认。',
        mcEmpty: '未选择模型 —— 用单模型默认 / 宿主默认。',
        mcNoCatalog: '当前内核不提供模型目录；请在配置文件里手填 provider/model。',
        mcUp: '上移', mcDown: '下移', mcRemove: '移除',
      },
    }
    const pick = l => String(l || '').toLowerCase().startsWith('zh') ? STRINGS.zh : STRINGS.en

    // 能力位 → 人类可读标签（capabilities 形如 agent-v1 / file-v1 / status-v1）。
    // 去掉 -vN 后缀再查表，未知能力保留原文（未来新增不至于显示成空白）。
    function capLabel(capability, t) {
      const base = String(capability || '').replace(/-v\d+$/i, '')
      const map = {
        agent: t.capAgent, file: t.capFile, status: t.capStatus,
        hello: t.capHello, room: t.capRoom,
      }
      return map[base] || String(capability || t.capUnknown)
    }

    // 回执时间行：开始/完成绝对时间 + 耗时。服务端 done 事件带 startedAtText/endedAtText，
    // 缺席时用 durationMs 兜底，都不给则不渲染（避免显示空行）。
    function receiptLine(out, t) {
      if (!out) return null
      const { startedAtText, endedAtText, durationMs } = out
      if (!startedAtText && !endedAtText && !Number.isFinite(durationMs)) return null
      const parts = []
      if (startedAtText) parts.push(`${t.receiptStart} ${startedAtText}`)
      if (endedAtText) parts.push(`${t.receiptEnd} ${endedAtText}`)
      if (Number.isFinite(durationMs)) parts.push(`${t.receiptElapsed} ${Math.round(durationMs)}ms`)
      return parts.join(' · ')
    }

    function readLocaleId(locale) {
      if (locale) {
        const snap = typeof locale.getSnapshot === 'function'
          ? locale.getSnapshot()
          : (typeof locale.getLocale === 'function' ? locale.getLocale() : null)
        if (snap && snap.active) return snap.active
      }
      return typeof navigator !== 'undefined' ? navigator.language : ''
    }

    function css() {
      return [
        '.dsh-fed-wrap{display:block;width:100%;max-width:100%;padding:12px;box-sizing:border-box;}',
        '.dsh-fed-dot{position:relative;display:inline-block;flex:none;width:10px;height:10px;}',
        '.dsh-fed-dot::after{content:"";position:absolute;inset:20%;border-radius:50%;background:currentColor;}',
        ".dsh-fed-dot[data-state='idle']{color:var(--dsw-alias-state-idle-primary);}",
        ".dsh-fed-dot[data-state='success']{color:var(--dsw-alias-state-success-primary);}",
        ".dsh-fed-dot[data-state='warning']{color:var(--dsw-alias-state-warn-primary);}",
        ".dsh-fed-dot[data-state='error']{color:var(--dsw-alias-state-error-primary);}",
        '.dsh-fed-h{color:var(--dsw-alias-label-primary);font-weight:600;margin-bottom:8px;}',
        '.dsh-fed-muted{color:var(--dsw-alias-label-secondary);font-size:11px;}',
        '.dsh-fed-input,.dsh-fed-ta{width:100%;box-sizing:border-box;padding:6px 8px;font-family:inherit;font-size:12px;',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;resize:vertical;}',
        '.dsh-fed-ta{min-height:56px;}',
        '.dsh-fed-btn{padding:6px 10px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;',
        'color:var(--dsw-alias-label-primary-foreground,#fff);background:var(--dsw-alias-button-primary-fill,#2563eb);',
        'border:none;border-radius:7px;}',
        '.dsh-fed-btn:disabled{opacity:.5;cursor:default;}',
        '.dsh-fed-out{margin-top:8px;padding:8px;white-space:pre-wrap;word-break:break-word;',
        'max-height:200px;overflow:auto;background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-out[data-ok="0"]{color:var(--dsw-alias-state-error-primary);}',
        '.dsh-fed-field{margin-bottom:7px;}',
        '.dsh-fed-field>label{display:block;margin-bottom:2px;}',
        '.dsh-fed-auto{padding:5px 7px;margin-bottom:4px;border-radius:6px;',
        'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);}',
        '.dsh-fed-auto b{font-weight:600;}',
        '.dsh-fed-selrow{margin-bottom:7px;}',
        '.dsh-fed-selrow select,.dsh-fed-gitrow select{width:100%;box-sizing:border-box;padding:6px 8px;font-family:inherit;font-size:12px;',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;}',
        // Git 平台下拉 + 令牌粘贴框并排（前下拉、后输入框）
        '.dsh-fed-gitrow{display:flex;gap:8px;align-items:flex-end;margin-bottom:7px;}',
        '.dsh-fed-gitrow>*{flex:1;min-width:0;}',
        // 状态胶囊：输入框工具行 + 输入框下方状态条统一胶囊样式（圆角 999px、带底色描边）。
        '.dsh-fed-capwrap{position:relative;display:inline-flex;align-items:center;}',
        '.dsh-fed-capsule{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;',
        'height:22px;padding:1px 10px;user-select:none;white-space:nowrap;font-size:11px;cursor:pointer;',
        'color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:999px;}',
        '.dsh-fed-capsule:hover,.dsh-fed-capsule[aria-expanded="true"]{',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);}',
        '.dsh-fed-capsule-bar{padding:1px 11px;}',
        '.dsh-fed-capsule-count{font-variant-numeric:tabular-nums;}',
        '.dsh-fed-capsule-sep{color:var(--dsw-alias-label-secondary);}',
        // 智能团队可视化卡片 + 任务板（设置页）。
        '.dsh-fed-team{margin-top:9px;padding:9px 10px;border:1px solid var(--dsw-alias-border-l1);',
        'border-radius:9px;background:var(--dsw-alias-bg-layer-1);}',
        '.dsh-fed-team-h{display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px;',
        'color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-team-hint{font-size:10px;color:var(--dsw-alias-label-secondary);margin:2px 0 7px;}',
        '.dsh-fed-team-members{display:flex;flex-wrap:wrap;gap:6px;}',
        '.dsh-fed-team-card{flex:1 1 210px;min-width:0;padding:7px 8px;border:1px solid var(--dsw-alias-border-l1);',
        'border-radius:8px;font-size:11px;color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-team-id{font-weight:600;word-break:break-all;}',
        '.dsh-fed-role-badge{display:inline-block;padding:1px 6px;border-radius:999px;font-size:10px;',
        'margin-left:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-team-row{display:flex;gap:5px;margin-top:5px;align-items:center;}',
        '.dsh-fed-team-in{flex:1;min-width:0;padding:4px 6px;font:inherit;font-size:11px;',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:6px;}',
        '.dsh-fed-team-btn{padding:3px 7px;font:inherit;font-size:11px;cursor:pointer;',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:6px;}',
        '.dsh-fed-team-filters{display:flex;gap:6px;margin:8px 0 4px;}',
        '.dsh-fed-team-task{display:flex;gap:6px;align-items:baseline;padding:5px 0;font-size:11px;',
        'border-top:1px solid var(--dsw-alias-border-l1);}',
        '.dsh-fed-team-task-main{flex:1;min-width:0;color:var(--dsw-alias-label-primary);word-break:break-word;}',
        '.dsh-fed-team-status{padding:1px 6px;border-radius:999px;font-size:10px;white-space:nowrap;',
        'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-team-status[data-status="ok"]{color:var(--dsw-alias-state-success-primary);}',
        '.dsh-fed-team-status[data-status="failed"]{color:var(--dsw-alias-state-error-primary);}',
        // 点击胶囊展开的模态弹窗：视口居中 + 遮罩 + 卡片，脱离工具行 overflow 限制。
        '.dsh-fed-pop-mask{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;',
        'padding:16px;box-sizing:border-box;background:rgba(0,0,0,.38);}',
        '.dsh-fed-pop-card{width:min(520px,100%);max-height:min(80vh,760px);overflow:auto;box-sizing:border-box;',
        'padding:16px;border-radius:14px;background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);box-shadow:0 20px 56px rgba(0,0,0,.28);',
        'color:var(--dsw-alias-label-primary);font-size:12px;}',
        '.dsh-fed-pop-head{display:flex;align-items:center;gap:8px;margin-bottom:12px;}',
        '.dsh-fed-pop-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-pop-count{padding:1px 8px;border-radius:999px;font-size:10px;',
        'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-pop-close{margin-left:auto;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;',
        'padding:0;font-size:16px;line-height:1;cursor:pointer;color:var(--dsw-alias-label-secondary);',
        'background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;}',
        '.dsh-fed-pop-close:hover{color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-pop-sec{padding-top:10px;margin-top:10px;border-top:1px solid var(--dsw-alias-border-l1);}',
        '.dsh-fed-pop-sec:first-of-type{padding-top:0;margin-top:0;border-top:none;}',
        '.dsh-fed-pop-sec-h{display:flex;align-items:center;gap:6px;margin-bottom:7px;font-size:11px;font-weight:600;',
        'color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-pop-peer{display:flex;align-items:center;gap:8px;padding:9px 10px;margin-bottom:6px;',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:9px;cursor:pointer;',
        'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-pop-peer:hover{background:var(--dsw-alias-bg-layer-2);}',
        '.dsh-fed-pop-peer[data-sel="1"]{border-color:var(--dsw-alias-state-success-primary);',
        'box-shadow:inset 0 0 0 1px var(--dsw-alias-state-success-primary);}',
        '.dsh-fed-pop-peer-name{font-weight:600;font-size:12px;word-break:break-all;}',
        '.dsh-fed-pop-peer-id{font-size:10px;color:var(--dsw-alias-label-secondary);word-break:break-all;}',
        '.dsh-fed-pop-caps{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;}',
        '.dsh-fed-pop-cap{padding:1px 6px;border-radius:999px;font-size:10px;',
        'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-pop-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:8px;}',
        '.dsh-fed-pop-hint{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary);margin-bottom:6px;}',
        '.dsh-fed-pop-task{display:flex;gap:8px;align-items:baseline;padding:7px 0;font-size:11px;',
        'border-top:1px solid var(--dsw-alias-border-l1);}',
        '.dsh-fed-pop-task:first-of-type{border-top:none;}',
        '.dsh-fed-pop-task-main{flex:1;min-width:0;color:var(--dsw-alias-label-primary);word-break:break-word;}',
        '.dsh-fed-pop-task-time{font-size:10px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}',
        // 模型回退链：provider 分组多选 + 已选有序列表（顺序即回退优先级）。
        '.dsh-fed-mc-group{margin-bottom:6px;}',
        '.dsh-fed-mc-gname{font-size:11px;color:var(--dsw-alias-label-secondary);margin-bottom:2px;}',
        '.dsh-fed-mc-opts{display:flex;flex-wrap:wrap;gap:6px;}',
        '.dsh-fed-mc-opt{display:inline-flex;align-items:center;gap:3px;font-size:11px;cursor:pointer;}',
        '.dsh-fed-mc-sel{padding:4px 6px;margin-bottom:4px;border-radius:6px;',
        'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);',
        'display:flex;align-items:center;gap:6px;font-size:11px;}',
        '.dsh-fed-mc-sel .dsh-fed-mc-idx{min-width:14px;color:var(--dsw-alias-brand-primary,#2563eb);font-weight:600;}',
        '.dsh-fed-mc-sel .dsh-fed-mc-label{flex:1;min-width:0;word-break:break-all;}',
        '.dsh-fed-mc-move{padding:0 5px;font-size:11px;cursor:pointer;background:transparent;',
        'color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;}',
        // 设置面板分组折叠：默认展开基本组，其余收起，页面从一长列缩到几屏。
        '.dsh-fed-grp{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;margin-bottom:6px;overflow:hidden;}',
        '.dsh-fed-grp>summary{padding:6px 9px;cursor:pointer;list-style:none;font-size:12px;font-weight:600;',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);user-select:none;}',
        '.dsh-fed-grp>summary::-webkit-details-marker{display:none;}',
        '.dsh-fed-grp>summary::before{content:"▸";display:inline-block;margin-right:6px;color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-grp[open]>summary::before{content:"▾";}',
        '.dsh-fed-grp-body{padding:8px 9px 2px;}',
        // 字段说明收敛为小字一行、最多两行，避免每项撑高。
        '.dsh-fed-hint{font-size:10px;line-height:1.35;color:var(--dsw-alias-label-secondary);margin:1px 0 4px;}',
        // ── 设置页重设：分组卡片 / 分类徽章 / 规则清单 / 保存栏 ──
        // 顶部概览卡：状态点 + 名称 + 节点数，一屏看懂联机状态。
        '.dsh-fed-hero{display:flex;align-items:center;gap:7px;padding:9px 11px;margin-bottom:9px;',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);}',
        '.dsh-fed-hero-name{font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-hero-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-left:auto;}',
        // 分类徽章：每台唯一 / 两端一致 / 本机设置 / 本机凭据，颜色区分，一眼知道改了影响谁。
        '.dsh-fed-badge{display:inline-block;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:600;',
        'line-height:1.5;white-space:nowrap;border:1px solid transparent;}',
        '.dsh-fed-badge[data-kind="unique"]{color:#2563eb;background:rgba(37,99,235,.1);border-color:rgba(37,99,235,.28);}',
        '.dsh-fed-badge[data-kind="match"]{color:#0f9d58;background:rgba(15,157,88,.1);border-color:rgba(15,157,88,.28);}',
        '.dsh-fed-badge[data-kind="local"]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));border-color:var(--dsw-alias-border-l1);}',
        '.dsh-fed-badge[data-kind="secret"]{color:#b06000;background:rgba(176,96,0,.1);border-color:rgba(176,96,0,.28);}',
        // 字段行：标签 + 徽章同一行，说明小字贴其下，输入框再下——窄屏自动折行。
        '.dsh-fed-label{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:2px;}',
        '.dsh-fed-label>label{font-weight:600;color:var(--dsw-alias-label-primary);}',
        // 联机规则正文：三类清单，每条 = 徽章 + 说明。
        '.dsh-fed-rule{display:flex;gap:7px;align-items:flex-start;margin-bottom:6px;}',
        '.dsh-fed-rule .dsh-fed-badge{flex:none;margin-top:1px;}',
        '.dsh-fed-rule-body{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-rule-title{font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:1px;}',
        // 保存栏：按钮 + 结果并排，窄屏结果整行；提示小字不再挤在按钮旁。
        '.dsh-fed-savebar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px;}',
        '.dsh-fed-savebar .dsh-fed-out{flex:1 1 100%;margin-top:0;}',
        // 自动获取只读行：键 + 值，值可断行，窄屏上下堆。
        '.dsh-fed-arow{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;padding:5px 7px;margin-bottom:4px;',
        'border-radius:6px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);}',
        '.dsh-fed-arow-k{font-weight:600;font-size:11px;color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-arow-v{font-size:11px;color:var(--dsw-alias-label-secondary);word-break:break-all;flex:1;min-width:0;}',
        // 窄屏（含 ohos 346dp）：Git 平台 + 令牌、两列并排改单列，避免挤成两条缝。
        '@media (max-width:420px){',
        '.dsh-fed-gitrow{flex-direction:column;align-items:stretch;}',
        '.dsh-fed-hero-meta{margin-left:0;flex-basis:100%;}',
        '}',
      ].join('')
    }

    function makePanel(locale) {
      const getJSON = async (path, body) => {
        const res = await fetch(path, body === undefined
          ? { headers: { Accept: 'application/json' } }
          : {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
        return res.json()
      }
      const apiJSON = async (path, method, body) => {
        const res = await fetch(path, {
          method: method || 'GET',
          headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
        return res.json()
      }

      // 用途说明小字：每个可设置项一行，跟在 label 后面。
      const hintEl = text => h('div', { className: 'dsh-fed-muted', style: { margin: '2px 0 4px' } }, text)
      // 分类徽章：字段标签旁标出「每台唯一 / 两端一致 / 本机设置 / 本机凭据」，
      // 与联机规则清单同款，让人不用读小字就知道改了影响谁（AGENTS §1.2）。
      const badgeEl = (text, kind) => text
        ? h('span', { className: 'dsh-fed-badge', 'data-kind': kind || 'local' }, text) : null
      const fieldLabel = (text, badgeText, kind) => h('div', { className: 'dsh-fed-label' },
        h('label', null, text), badgeEl(badgeText, kind))
      const ruleEl = (badgeText, kind, title, body) => h('div', { className: 'dsh-fed-rule' },
        badgeEl(badgeText, kind),
        h('div', { className: 'dsh-fed-rule-body' },
          h('div', { className: 'dsh-fed-rule-title' }, title), body))
      const autoRow = (key, value) => h('div', { className: 'dsh-fed-arow' },
        h('span', { className: 'dsh-fed-arow-k' }, key),
        h('span', { className: 'dsh-fed-arow-v' }, value))

      function FederationPanel() {
        const [localeId, setLocaleId] = useState(() => readLocaleId(locale))
        const [peers, setPeers] = useState([])
        const [available, setAvailable] = useState(false)
        const [teamMembers, setTeamMembers] = useState([])
        const [teamTasks, setTeamTasks] = useState([])
        const [roleDrafts, setRoleDrafts] = useState({})
        const [descDrafts, setDescDrafts] = useState({})
        const [teamFilterRole, setTeamFilterRole] = useState('')
        const [teamFilterStatus, setTeamFilterStatus] = useState('')
        const [teamOut, setTeamOut] = useState(null)
        const [cfg, setCfg] = useState(null)          // { editable, secrets, auto, writable }
        const [cfgDraft, setCfgDraft] = useState({})  // 可编辑字段草稿
        const [cfgSecrets, setCfgSecrets] = useState({}) // 密钥草稿（空=维持原值）
        const [cfgBusy, setCfgBusy] = useState(false)
        const [cfgOut, setCfgOut] = useState(null)
        const [modelCatalog, setModelCatalog] = useState(null) // { available, groups, default, failures }
        const [modelChainDraft, setModelChainDraft] = useState([]) // 有序 [{provider, model, reasoningEffort?}]
        const [irohPlatform, setIrohPlatform] = useState('')   // "platform-arch"
        const [irohBusy, setIrohBusy] = useState(false)
        const [irohOut, setIrohOut] = useState(null)
        const t = pick(localeId)

        const refresh = useCallback(async () => {
          try {
            const d = await getJSON('/federation/peers')
            setAvailable(d.available === true)
            setPeers(Array.isArray(d.peers) ? d.peers : [])
          } catch { setAvailable(false); setPeers([]) }
        }, [])

        useEffect(() => {
          if (!locale || typeof locale.subscribe !== 'function') return
          return locale.subscribe(() => setLocaleId(readLocaleId()))
        }, [])
        useEffect(() => {
          refresh()
          const id = setInterval(refresh, 5000)
          return () => clearInterval(id)
        }, [refresh])
        // 智能团队可视化：成员角色画像 + 任务板（在途 + 后台已完成），5s 轮询。
        const refreshTeam = useCallback(async () => {
          try {
            const d = await apiJSON('/federation/team')
            if (Array.isArray(d?.members)) {
              setTeamMembers(d.members)
              setRoleDrafts(prev => {
                const next = { ...prev }
                for (const m of d.members) if (next[m.id] === undefined) next[m.id] = m.role || ''
                return next
              })
              setDescDrafts(prev => {
                const next = { ...prev }
                for (const m of d.members) if (next[m.id] === undefined) next[m.id] = m.description || ''
                return next
              })
            }
          } catch { setTeamMembers([]) }
          try {
            const q = new URLSearchParams()
            if (teamFilterRole) q.set('role', teamFilterRole)
            if (teamFilterStatus) q.set('status', teamFilterStatus)
            const d = await apiJSON(`/federation/tasks${q.size ? `?${q}` : ''}`)
            setTeamTasks(Array.isArray(d?.tasks) ? d.tasks : [])
          } catch { setTeamTasks([]) }
        }, [teamFilterRole, teamFilterStatus])
        useEffect(() => {
          refreshTeam()
          const id = setInterval(refreshTeam, 5000)
          return () => clearInterval(id)
        }, [refreshTeam])
        const saveTeamRole = async id => {
          try {
            const d = await apiJSON('/federation/team', 'POST', {
              id, role: roleDrafts[id] ?? '', description: descDrafts[id] ?? '',
            })
            setTeamOut(d?.ok ? { ok: true, text: t.teamSaved } : { ok: false, text: d?.code || 'failed' })
            await Promise.all([refreshTeam(), refresh()])
          } catch (e) { setTeamOut({ ok: false, text: String(e?.message ?? 'failed') }) }
        }
        const clearTeamRole = async id => {
          try {
            const d = await apiJSON('/federation/team', 'DELETE', { id })
            setTeamOut(d?.ok ? { ok: true, text: t.teamSaved } : { ok: false, text: d?.code || 'failed' })
            setRoleDrafts(prev => ({ ...prev, [id]: '' }))
            setDescDrafts(prev => ({ ...prev, [id]: '' }))
            await Promise.all([refreshTeam(), refresh()])
          } catch (e) { setTeamOut({ ok: false, text: String(e?.message ?? 'failed') }) }
        }
        // 设置面板：拉取可编辑字段 + 自动获取来源（密钥不回明文）。
        const refreshConfig = useCallback(async () => {
          try {
            const d = await getJSON('/federation/config')
            if (!d.available) { setCfg(null); return }
            setCfg(d)
            setCfgDraft({ ...(d.editable || {}) })
            setCfgSecrets({})
            setModelChainDraft(Array.isArray(d.editable?.modelChain) ? d.editable.modelChain.map(x => ({ ...x })) : [])
            if (d.irohDownload) setIrohPlatform(`${d.irohDownload.platform}-${d.irohDownload.arch}`)
          } catch { setCfg(null) }
          // 模型目录单独拉：可选服务缺席时 available=false，面板降级为手填 provider/model。
          try { setModelCatalog(await getJSON('/federation/models')) } catch { setModelCatalog({ available: false, groups: [] }) }
        }, [])
        useEffect(() => {
          refreshConfig()
        }, [refreshConfig])

        const setCfgField = (key, value) => setCfgDraft(prev => ({ ...prev, [key]: value }))
        const setCfgSecret = (key, value) => setCfgSecrets(prev => ({ ...prev, [key]: value }))

        // 模型回退链操作：一个 provider/model 只会出现一次；勾选顺序 = 回退优先级。
        const toggleModel = (provider, model) => setModelChainDraft(prev => {
          const idx = prev.findIndex(x => x.provider === provider && x.model === model)
          if (idx >= 0) return prev.filter((_, i) => i !== idx)
          return [...prev, { provider, model }]
        })
        const moveModel = (index, delta) => setModelChainDraft(prev => {
          const j = index + delta
          if (j < 0 || j >= prev.length) return prev
          const next = [...prev]
          ;[next[index], next[j]] = [next[j], next[index]]
          return next
        })
        const removeModel = index => setModelChainDraft(prev => prev.filter((_, i) => i !== index))

        const saveConfig = async () => {
          if (!cfgDraft || cfgBusy) return
          setCfgBusy(true)
          setCfgOut(null)
          // 只提交可编辑字段；密钥空串省略（服务端当作维持原值）。
          const body = { ...cfgDraft }
          // 模型回退链：空数组表示清空（回到单模型/宿主默认）；非空按草稿顺序提交。
          body.modelChain = modelChainDraft.filter(x => x && x.provider && x.model)
            .map(x => ({ provider: x.provider, model: x.model,
              ...(x.reasoningEffort ? { reasoningEffort: x.reasoningEffort } : {}) }))
          for (const [k, v] of Object.entries(cfgSecrets)) {
            if (v !== '') body[k] = v
          }
          if (Array.isArray(body.allowedPeers)) body.allowedPeers = body.allowedPeers
          else if (typeof body.allowedPeers === 'string') {
            body.allowedPeers = body.allowedPeers.split(/[,，\s]+/).filter(Boolean)
          }
          if (Array.isArray(body.blockedPeers)) body.blockedPeers = body.blockedPeers
          else if (typeof body.blockedPeers === 'string') {
            body.blockedPeers = body.blockedPeers.split(/[,，\s]+/).filter(Boolean)
          }
          try {
            // iroh/mesh 模式且本机尚未装 iroh 二进制时，保存即自动下载，不再要求手点下载按钮。
            // transportMode 缺省按面板默认 iroh 处理（与服务端默认值一致）。
            const chosenMode = body.transportMode || 'iroh'
            if ((chosenMode === 'iroh' || chosenMode === 'mesh') && !cfg?.irohDownload?.installed) {
              setCfgOut({ ok: true, text: t.irohDownloading })
              const down = await getJSON('/federation/iroh/download', {})
              if (!down.ok) {
                setCfgOut({ ok: false, text: down.code || 'download-failed' })
                return
              }
            }
            const d = await getJSON('/federation/config/save', body)
            if (d.ok) {
              setCfgOut({ ok: true, text: t.settingsSaved })
            } else {
              setCfgOut({ ok: false, text: d.code === 'config-editor-unavailable'
                ? t.settingsNoEditor : (d.code || 'failed') })
            }
          } catch (e) {
            setCfgOut({ ok: false, text: String(e?.message ?? 'failed') })
          } finally { setCfgBusy(false) }
        }

        // iroh 二进制下载：三源竞速由服务端完成，面板只选平台并展示结果。
        const downloadIroh = async () => {
          if (irohBusy || !irohPlatform) return
          const [platform, arch] = irohPlatform.split('-')
          setIrohBusy(true)
          setIrohOut(null)
          try {
            const d = await getJSON('/federation/iroh/download', { platform, arch })
            if (d.ok) {
              setIrohOut({ ok: true, text: `${t.irohDownloaded} ${d.source} · ${d.asset}` })
              refreshConfig()
            } else {
              setIrohOut({ ok: false, text: d.code || 'failed' })
            }
          } catch (e) {
            setIrohOut({ ok: false, text: String(e?.message ?? 'failed') })
          } finally { setIrohBusy(false) }
        }

        const state = !available ? 'idle' : 'success'
        const status = !available ? t.off : `${peers.length} ${t.peers} · ${t.online}`
        // 下拉默认值与条件渲染必须同源：原先 select 显示 iroh/git，但条件用严格相等，
        // 草稿未设置时两个分支都不渲染，用户看不到 iroh 下载 / 会合配置字段。
        const transportMode = cfgDraft.transportMode ?? 'iroh'
        const rendezvous = cfgDraft.rendezvousBackend ?? 'git'

        return h('div', { className: 'dsh-fed-wrap' },
          h('style', null, css()),
          // 顶部概览卡：状态点 + 名称 + 节点数，一屏看懂联机状态。
          h('div', { className: 'dsh-fed-hero' },
            h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
            h('span', { className: 'dsh-fed-hero-name' }, t.label),
            h('span', { className: 'dsh-fed-hero-meta' }, status)),
          // 智能团队可视化：成员角色画像（本机设置）+ 任务板（在途 + 已完成）。
          h('div', { className: 'dsh-fed-team' },
            h('div', { className: 'dsh-fed-team-h' },
              h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
              t.teamTitle),
            h('div', { className: 'dsh-fed-team-hint' }, t.teamHint),
            teamMembers.length === 0
              ? h('div', { className: 'dsh-fed-muted' }, t.noPeers)
              : h('div', { className: 'dsh-fed-team-members' }, teamMembers.map(m =>
                h('div', { key: m.id, className: 'dsh-fed-team-card' },
                  h('div', null,
                    h('span', { className: 'dsh-fed-dot', 'data-state': m.online ? 'success' : 'idle', 'aria-hidden': 'true' }),
                    h('span', { className: 'dsh-fed-team-id' }, m.id),
                    m.role
                      ? h('span', { className: 'dsh-fed-role-badge' }, m.role)
                      : h('span', { className: 'dsh-fed-muted' }, ` · ${t.teamNoRole}`),
                    !m.online ? h('span', { className: 'dsh-fed-muted' }, ` (${t.teamOffline})`) : null),
                  m.description ? h('div', { className: 'dsh-fed-muted' }, m.description) : null,
                  h('div', { className: 'dsh-fed-team-row' },
                    h('input', {
                      className: 'dsh-fed-team-in', value: roleDrafts[m.id] ?? '',
                      placeholder: t.teamRolePlaceholder, 'aria-label': `${m.id} ${t.teamRole}`,
                      onChange: e => setRoleDrafts(prev => ({ ...prev, [m.id]: e.target.value })),
                    }),
                    h('button', {
                      type: 'button', className: 'dsh-fed-team-btn',
                      disabled: !(roleDrafts[m.id] ?? '').trim() && !(descDrafts[m.id] ?? '').trim(),
                      onClick: () => saveTeamRole(m.id),
                    }, t.teamSet),
                    h('button', {
                      type: 'button', className: 'dsh-fed-team-btn',
                      disabled: !m.role && !m.description,
                      onClick: () => clearTeamRole(m.id),
                    }, t.teamClear)),
                  h('div', { className: 'dsh-fed-team-row' },
                    h('input', {
                      className: 'dsh-fed-team-in', value: descDrafts[m.id] ?? '',
                      placeholder: t.teamDescPlaceholder, 'aria-label': `${m.id} ${t.teamDesc}`,
                      onChange: e => setDescDrafts(prev => ({ ...prev, [m.id]: e.target.value })),
                    }))))),
            h('div', { className: 'dsh-fed-team-h', style: { marginTop: 9 } }, t.teamTasksTitle),
            h('div', { className: 'dsh-fed-team-filters' },
              h('select', {
                className: 'dsh-fed-team-in', value: teamFilterRole, 'aria-label': t.teamFilterRole,
                onChange: e => setTeamFilterRole(e.target.value),
              },
                h('option', { value: '' }, t.teamFilterRole),
                [...new Set(teamMembers.map(m => m.role).filter(Boolean))].map(role =>
                  h('option', { key: role, value: role }, role))),
              h('select', {
                className: 'dsh-fed-team-in', value: teamFilterStatus, 'aria-label': t.teamFilterStatus,
                onChange: e => setTeamFilterStatus(e.target.value),
              },
                h('option', { value: '' }, t.teamFilterStatus),
                h('option', { value: 'running' }, t.teamStatusRunning),
                h('option', { value: 'ok' }, t.teamStatusOk),
                h('option', { value: 'failed' }, t.teamStatusFailed))),
            teamTasks.length === 0
              ? h('div', { className: 'dsh-fed-muted' }, t.teamTasksEmpty)
              : h('div', null, teamTasks.map(task =>
                h('div', { key: task.callId, className: 'dsh-fed-team-task' },
                  h('span', {
                    className: 'dsh-fed-team-status', 'data-status': task.status,
                  }, task.status === 'ok' ? t.teamStatusOk : (task.status === 'failed' ? t.teamStatusFailed : t.teamStatusRunning)),
                  h('span', { className: 'dsh-fed-team-task-main' },
                    `${task.peer || ''}${task.role ? ` (${task.role})` : ''} · ${String(task.text || '').slice(0, 120)}`),
                  h('span', { className: 'dsh-fed-muted' }, task.startedAt || '')))),
            teamOut ? h('div', {
              className: 'dsh-fed-muted', 'data-ok': teamOut.ok ? '1' : '0', style: { marginTop: 5 },
            }, teamOut.text) : null),
          // 面板只保留设置页：派活/房间/文件已移到会话页（@派活 + 工具），此处不再铺开。
          h('div', null,
            h('div', { className: 'dsh-fed-muted' }, t.settingsCompact),
            !cfg
              ? h('div', { className: 'dsh-fed-muted', style: { marginTop: 8 } }, t.off)
              : h('div', { style: { marginTop: 8 } },
                // 保存栏：按钮 + 结果并排，窄屏结果整行；提示小字单独一行。
                h('div', { className: 'dsh-fed-savebar' },
                  h('button', {
                    className: 'dsh-fed-btn', disabled: cfgBusy, onClick: saveConfig,
                  }, cfgBusy ? t.settingsSaving : t.settingsSave),
                  cfgOut && h('div', {
                    className: 'dsh-fed-out', 'data-ok': cfgOut.ok ? '1' : '0',
                  }, cfgOut.text)),
                h('div', { className: 'dsh-fed-muted', style: { marginBottom: 8 } }, t.saveReloadHint),
                // 联机规则：折叠头只放短标题，正文分三类清单；默认收起，老用户不用每次看。
                h('details', { className: 'dsh-fed-grp' },
                  h('summary', null, t.settingsRulesTitle),
                  h('div', { className: 'dsh-fed-grp-body' },
                    ruleEl(t.badgeUnique, 'unique', t.rulesUnique, t.rulesUniqueItems),
                    ruleEl(t.badgeMatch, 'match', t.rulesMatch, t.rulesMatchItems),
                    ruleEl(t.badgeLocal, 'local', t.rulesLocal, t.rulesLocalItems))),
                // ── 基本 ──
                h('details', { className: 'dsh-fed-grp', open: true },
                  h('summary', null, t.grpBasic),
                  h('div', { className: 'dsh-fed-grp-body' },
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fPeerId, t.badgeUnique, 'unique'),
                      hintEl(t.hPeerId),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.peerId ?? '',
                        'aria-label': t.fPeerId, onChange: e => setCfgField('peerId', e.target.value),
                      })),
                    // 工作目录：让派活会话落在 DSH 常用目录，与宿主默认一致、便于查找。
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fCwd, t.badgeLocal, 'local'),
                      hintEl(`${t.hCwd} ${t.settingsFrom}=${cfg.auto?.cwdSource?.source || '—'}：${cfg.auto?.cwdSource?.value || '—'}`),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.cwd ?? '',
                        placeholder: cfg.auto?.cwdSource?.value || '',
                        'aria-label': t.fCwd, onChange: e => setCfgField('cwd', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fListenPort, t.badgeLocal, 'local'),
                      hintEl(t.hListenPort),
                      h('input', {
                        className: 'dsh-fed-input', type: 'number', min: 0, max: 65535,
                        value: cfgDraft.listenPort || '', placeholder: t.dListenPort,
                        'aria-label': t.fListenPort,
                        onChange: e => setCfgField('listenPort', Number(e.target.value)),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fListenHost, t.badgeLocal, 'local'),
                      hintEl(t.hListenHost),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.listenHost ?? '127.0.0.1', placeholder: '127.0.0.1',
                        'aria-label': t.fListenHost, onChange: e => setCfgField('listenHost', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-selrow' },
                      fieldLabel(t.fTransport, t.badgeMatch, 'match'),
                      hintEl(t.hTransport),
                      h('select', {
                        value: transportMode,
                        'aria-label': t.fTransport,
                        onChange: e => setCfgField('transportMode', e.target.value),
                      }, ['direct', 'iroh', 'mesh'].map(m => h('option', { key: m, value: m }, m)))),
                    (transportMode === 'iroh' || transportMode === 'mesh')
                      && h('div', { className: 'dsh-fed-field' },
                        h('label', null, t.irohDownload),
                        hintEl(t.hIrohDownload),
                        h('div', { className: 'dsh-fed-gitrow' },
                          h('select', {
                            value: irohPlatform,
                            'aria-label': t.irohPlatform,
                            onChange: e => setIrohPlatform(e.target.value),
                          }, (cfg.irohDownload?.platforms || []).map(p =>
                            h('option', {
                              key: `${p.platform}-${p.arch}`, value: `${p.platform}-${p.arch}`,
                            }, `${p.platform}-${p.arch}`))),
                          h('button', {
                            className: 'dsh-fed-btn', disabled: irohBusy || !irohPlatform,
                            onClick: downloadIroh,
                          }, irohBusy ? t.irohDownloading : t.irohDownloadBtn),
                        ),
                        cfg.irohDownload?.installed
                          && h('div', { className: 'dsh-fed-muted' },
                            `${t.fIrohBinary}: ${t.irohInstalled}`),
                        irohOut && h('div', {
                          className: 'dsh-fed-out', 'data-ok': irohOut.ok ? '1' : '0',
                        }, irohOut.text),
                      ),
                  )),
                // ── 网络与节点 ──
                h('details', { className: 'dsh-fed-grp' },
                  h('summary', null, t.grpNetwork),
                  h('div', { className: 'dsh-fed-grp-body' },
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fAllowedPeers, t.badgeLocal, 'local'),
                      hintEl(t.hAllowedPeers),
                      h('input', {
                        className: 'dsh-fed-input',
                        value: Array.isArray(cfgDraft.allowedPeers) ? cfgDraft.allowedPeers.join(', ') : (cfgDraft.allowedPeers ?? ''),
                        'aria-label': t.fAllowedPeers,
                        onChange: e => setCfgField('allowedPeers', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fBlockedPeers, t.badgeLocal, 'local'),
                      hintEl(t.hBlockedPeers),
                      h('input', {
                        className: 'dsh-fed-input',
                        value: Array.isArray(cfgDraft.blockedPeers) ? cfgDraft.blockedPeers.join(', ') : (cfgDraft.blockedPeers ?? ''),
                        'aria-label': t.fBlockedPeers,
                        onChange: e => setCfgField('blockedPeers', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(`${t.fAuthToken}（${t.fSecretHint}）`, t.badgeMatch, 'match'),
                      hintEl(t.hAuthToken),
                      h('input', {
                        className: 'dsh-fed-input', type: 'password', autoComplete: 'new-password',
                        value: cfgSecrets.authToken ?? '', placeholder: cfg.secrets?.authToken ? t.settingsSet : t.settingsUnset,
                        'aria-label': t.fAuthToken, onChange: e => setCfgSecret('authToken', e.target.value),
                      })),
                  )),
                // ── 会合发现 ──
                h('details', { className: 'dsh-fed-grp' },
                  h('summary', null, t.grpRendezvous),
                  h('div', { className: 'dsh-fed-grp-body' },
                    h('div', { className: 'dsh-fed-selrow' },
                      fieldLabel(t.fRendezvousBackend, t.badgeMatch, 'match'),
                      hintEl(t.hRendezvousBackend),
                      h('select', {
                        value: rendezvous,
                        'aria-label': t.fRendezvousBackend,
                        onChange: e => setCfgField('rendezvousBackend', e.target.value),
                      }, ['http', 'git'].map(m => h('option', { key: m, value: m }, m)))),
                    rendezvous === 'http' && h('div', { className: 'dsh-fed-field' },
                      h('label', null, t.fRendezvousUrl),
                      hintEl(t.hRendezvousUrl),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.rendezvousUrl ?? '',
                        'aria-label': t.fRendezvousUrl, onChange: e => setCfgField('rendezvousUrl', e.target.value),
                      })),
                    rendezvous === 'http' && h('div', { className: 'dsh-fed-field' },
                      fieldLabel(`${t.fRendezvousToken}（${t.fSecretHint}）`, t.badgeMatch, 'match'),
                      hintEl(t.hRendezvousToken),
                      h('input', {
                        className: 'dsh-fed-input', type: 'password', autoComplete: 'new-password',
                        value: cfgSecrets.rendezvousToken ?? '',
                        placeholder: cfg.secrets?.rendezvousToken ? t.settingsSet : t.settingsUnset,
                        'aria-label': t.fRendezvousToken,
                        onChange: e => setCfgSecret('rendezvousToken', e.target.value),
                      })),
                    rendezvous === 'git' && h('div', null,
                      h('div', { className: 'dsh-fed-gitrow' },
                        h('div', null,
                          fieldLabel(t.fGitPlatform, t.badgeMatch, 'match'),
                          hintEl(t.hGitPlatform),
                          h('select', {
                            value: cfgDraft.gitPlatform ?? 'gitee',
                            'aria-label': t.fGitPlatform,
                            onChange: e => setCfgField('gitPlatform', e.target.value),
                          }, ['gitee', 'github', 'atomgit'].map(m => h('option', { key: m, value: m }, m)))),
                        h('div', null,
                          fieldLabel(t.fGitToken, t.badgeSecret, 'secret'),
                          hintEl(t.hGitToken),
                          h('input', {
                            className: 'dsh-fed-input', type: 'password', autoComplete: 'new-password',
                            value: cfgSecrets.gitToken ?? '',
                            placeholder: cfg.secrets?.gitToken ? t.settingsSet : t.settingsUnset,
                            'aria-label': t.fGitToken,
                            onChange: e => setCfgSecret('gitToken', e.target.value),
                          }))),
                      h('div', { className: 'dsh-fed-field' },
                        h('label', null, t.fGitRepo),
                        hintEl(t.hGitRepo),
                        h('div', { className: 'dsh-fed-auto' },
                          `${t.fGitRepo}: ${cfg.auto?.gitRepo?.value ?? 'federation-RENDEZVOUS'} · ${t.settingsFrom}=fixed`))),
                  )),
                // ── 模型与高级 ──
                h('details', { className: 'dsh-fed-grp' },
                  h('summary', null, t.grpModel),
                  h('div', { className: 'dsh-fed-grp-body' },
                    h('div', { className: 'dsh-fed-field' },
                      fieldLabel(t.fModelChain, t.badgeLocal, 'local'),
                      hintEl(t.hModelChain),
                      modelChainDraft.length
                        ? h('div', null, modelChainDraft.map((item, i) =>
                          h('div', { className: 'dsh-fed-mc-sel', key: `${item.provider}/${item.model}` },
                            h('span', { className: 'dsh-fed-mc-idx' }, `${i + 1}.`),
                            h('span', { className: 'dsh-fed-mc-label' }, `${item.provider} / ${item.model}`),
                            h('button', {
                              className: 'dsh-fed-mc-move', 'aria-label': t.mcUp,
                              disabled: i === 0, onClick: () => moveModel(i, -1),
                            }, '↑'),
                            h('button', {
                              className: 'dsh-fed-mc-move', 'aria-label': t.mcDown,
                              disabled: i === modelChainDraft.length - 1, onClick: () => moveModel(i, 1),
                            }, '↓'),
                            h('button', {
                              className: 'dsh-fed-mc-move', 'aria-label': t.mcRemove,
                              onClick: () => removeModel(i),
                            }, '×'))))
                        : h('div', { className: 'dsh-fed-muted' }, t.mcEmpty),
                      modelCatalog?.available && modelCatalog.groups?.length
                        ? h('div', { style: { marginTop: 6 } }, modelCatalog.groups.map(group =>
                          h('div', { className: 'dsh-fed-mc-group', key: group.id },
                            h('div', { className: 'dsh-fed-mc-gname' }, group.name || group.id),
                            h('div', { className: 'dsh-fed-mc-opts' }, group.models.map(m => {
                              const checked = modelChainDraft.some(x =>
                                x.provider === group.id && x.model === m.id)
                              return h('label', {
                                className: 'dsh-fed-mc-opt',
                                key: `${group.id}/${m.id}`,
                                title: m.description || m.name,
                              },
                              h('input', {
                                type: 'checkbox', checked,
                                onChange: () => toggleModel(group.id, m.id),
                              }), m.name || m.id)
                            })))))
                        : h('div', { className: 'dsh-fed-muted', style: { marginTop: 6 } }, t.mcNoCatalog),
                    ),
                  )),
                // ── 自动获取（只读） ──
                h('details', { className: 'dsh-fed-grp' },
                  h('summary', null, t.settingsAuto),
                  h('div', { className: 'dsh-fed-grp-body' },
                    autoRow(t.fGitOwner, `${cfg.auto?.gitOwner?.value || '—'} · ${t.settingsFrom}=${cfg.auto?.gitOwner?.source || '—'}`),
                    autoRow(t.fHostId, `${cfg.auto?.hostId?.value ?? '—'} · ${t.settingsFrom}=${cfg.auto?.hostId?.source || '—'}`),
                    autoRow(t.fGitToken, `${cfg.auto?.gitToken?.configured ? t.settingsSet : t.settingsUnset} · ${t.settingsFrom}=${cfg.auto?.gitToken?.source || '—'}`),
                    autoRow(t.fIrohBinary, `${cfg.auto?.irohBinary?.value ?? '—'} · ${t.settingsFrom}=${cfg.auto?.irohBinary?.source || '—'}`),
                    autoRow(t.fIrohTicket, `${cfg.auto?.irohTicket?.configured ? t.settingsSet : t.settingsUnset} · ${t.settingsFrom}=${cfg.auto?.irohTicket?.source || '—'}`),
                    autoRow(t.fModel, `${cfg.auto?.model?.provider ?? '—'} / ${cfg.auto?.model?.model ?? '—'}`),
                  )),
              )),
        )
      }
      return FederationPanel
    }

    // 状态胶囊两处显示（同一份数据、两种呈现）：
    //   ① 输入框工具行左侧 conversation.input.left（模型选择器之前）：精简版，可点击。
    //   ② 输入框下方状态条 conversation.composer.dock：原版本，纯展示。
    // 两者都是 session scope 槽位，新会话重建时可能要重新注册——胶囊是入口之一，但
    // @派活（InputTriggerSource）与 federation_dispatch 工具在 root scope，丢胶囊不影响派活。
    // 点击胶囊展开浮层：列在线节点 + 快速派活（任务/回执时间），把「面板派活」搬进会话页。
    function makeCapsule(locale, variant) {
      const quickDispatch = async (target, text, t, onDone) => {
        if (!target || !text.trim()) return
        try {
          const res = await fetch('/federation/invoke', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target, capability: 'agent', params: { prompt: text.trim() } }),
          })
          const data = await res.json()
          const receipt = receiptLine(data, t)
          onDone({
            ok: data?.ok === true,
            text: data?.ok === true
              ? String(data.text ?? t.ok)
              : String(data?.code ?? t.fail),
            receipt,
          })
        } catch (e) {
          onDone({ ok: false, text: String(e?.message ?? t.fail), receipt: '' })
        }
      }

      function StatusCapsule() {
        const [localeId, setLocaleId] = useState(() => readLocaleId(locale))
        const [peers, setPeers] = useState([])
        const [tasks, setTasks] = useState([])
        const [available, setAvailable] = useState(false)
        const [open, setOpen] = useState(false)
        const [target, setTarget] = useState('')
        const [task, setTask] = useState('')
        const [busy, setBusy] = useState(false)
        const [result, setResult] = useState(null)
        const t = pick(localeId)
        useEffect(() => {
          if (!locale || typeof locale.subscribe !== 'function') return
          return locale.subscribe(() => setLocaleId(readLocaleId()))
        }, [])
        useEffect(() => {
          let alive = true
          const refresh = async () => {
            try {
              const d = await fetch('/federation/peers', { headers: { Accept: 'application/json' } }).then(r => r.json())
              if (!alive) return
              setAvailable(d.available === true)
              setPeers(Array.isArray(d.peers) ? d.peers : [])
              setTarget(cur => (cur && d.peers?.some(p => p.id === cur)) ? cur : (d.peers?.[0]?.id ?? ''))
            } catch { if (alive) { setAvailable(false); setPeers([]) } }
            try {
              const d = await fetch('/federation/tasks', { headers: { Accept: 'application/json' } }).then(r => r.json())
              if (alive) setTasks(Array.isArray(d?.tasks) ? d.tasks : [])
            } catch { if (alive) setTasks([]) }
          }
          refresh()
          const id = setInterval(refresh, 5000)
          return () => { alive = false; clearInterval(id) }
        }, [])
        useEffect(() => {
          if (!open) return
          const onKey = e => { if (e.key === 'Escape') setOpen(false) }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
        }, [open])
        // 与面板头同语义：未启用=idle（灰，非告警）；在线有节点=success；在线无节点=idle。
        const state = !available ? 'idle' : (peers.length ? 'success' : 'idle')
        const send = async () => {
          if (busy || !target || !task.trim()) return
          setBusy(true)
          setResult(null)
          await quickDispatch(target, task, t, r => { setResult(r); setBusy(false); setTask('') })
        }
        return h('div', { className: 'dsh-fed-capwrap' },
          // 会话页独立注入样式：未打开过设置页时胶囊与弹窗同样有完整外观。
          h('style', null, css()),
          h('button', {
            type: 'button',
            className: variant === 'bar' ? 'dsh-fed-capsule dsh-fed-capsule-bar' : 'dsh-fed-capsule',
            title: t.capsuleOpen,
            'aria-label': t.capsuleOpen,
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen(v => !v),
          },
            h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
            variant === 'bar'
              ? h('span', null,
                `${t.capsuleBar} · ${peers.length}`,
                h('span', { className: 'dsh-fed-capsule-sep' }, ' · '),
                h('span', { className: 'dsh-fed-capsule-count' }, String(tasks.length)))
              : h('span', null,
                h('span', { className: 'dsh-fed-capsule-count' }, String(peers.length)),
                tasks.length
                  ? h('span', { className: 'dsh-fed-capsule-sep' }, ` · ${tasks.length}`)
                  : null)),
          open && h('div', {
            className: 'dsh-fed-pop-mask',
            onClick: () => setOpen(false),
          }, h('div', {
            className: 'dsh-fed-pop-card', role: 'dialog', 'aria-modal': 'true',
            'aria-label': t.capsuleTitle,
            onClick: e => e.stopPropagation(),
          },
            h('div', { className: 'dsh-fed-pop-head' },
              h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
              h('span', { className: 'dsh-fed-pop-title' }, t.capsuleTitle),
              h('span', { className: 'dsh-fed-pop-count' }, `${peers.length} ${t.online}`),
              h('button', {
                type: 'button', className: 'dsh-fed-pop-close', title: t.close,
                'aria-label': t.close, onClick: () => setOpen(false),
              }, '×')),
            h('div', { className: 'dsh-fed-pop-sec' },
              h('div', { className: 'dsh-fed-pop-sec-h' }, t.capsuleTitle),
              peers.length === 0
                ? h('div', { className: 'dsh-fed-pop-hint' }, t.noPeers)
                : h('div', null, peers.map(p =>
                  h('div', {
                    key: p.id, className: 'dsh-fed-pop-peer', 'data-sel': target === p.id ? '1' : '0',
                    onClick: () => setTarget(p.id),
                  },
                    h('span', { className: 'dsh-fed-dot', 'data-state': p.online ? 'success' : 'idle' }),
                    h('div', { style: { flex: 1, minWidth: 0 } },
                      h('div', { className: 'dsh-fed-pop-peer-name' },
                        p.name || p.id,
                        p.role ? h('span', { className: 'dsh-fed-role-badge' }, p.role) : null),
                      p.id && p.name ? h('div', { className: 'dsh-fed-pop-peer-id' }, p.id) : null,
                      h('div', { className: 'dsh-fed-pop-caps' },
                        (p.capabilities || []).map(c => h('span', {
                          key: c, className: 'dsh-fed-pop-cap',
                        }, capLabel(c, t))))))))),
            h('div', { className: 'dsh-fed-pop-sec' },
              h('div', { className: 'dsh-fed-pop-sec-h' }, t.capsuleSendTitle),
              h('div', { className: 'dsh-fed-pop-hint' }, t.capsuleHint),
              h('textarea', {
                className: 'dsh-fed-ta', value: task, 'aria-label': t.prompt,
                placeholder: t.capsuleTask, onChange: e => setTask(e.target.value),
                style: { minHeight: 72, marginTop: 0 },
              }),
              h('div', { className: 'dsh-fed-pop-actions' },
                h('button', {
                  className: 'dsh-fed-btn', disabled: busy || !target || !task.trim(),
                  onClick: send,
                }, busy ? t.sending : t.send)),
              result && h('div', {
                className: 'dsh-fed-out', 'data-ok': result.ok ? '1' : '0', style: { marginTop: 8 },
              }, [
                `${result.ok ? t.ok : t.fail}: ${result.text}`,
                result.receipt ? h('div', { className: 'dsh-fed-muted' }, result.receipt) : null,
              ])),
            h('div', { className: 'dsh-fed-pop-sec' },
              h('div', { className: 'dsh-fed-pop-sec-h' },
                t.teamTasksTitle,
                h('span', { className: 'dsh-fed-pop-count' }, String(tasks.length))),
              tasks.length === 0
                ? h('div', { className: 'dsh-fed-pop-hint' }, t.teamTasksEmpty)
                : tasks.slice(0, 6).map(item =>
                  h('div', { key: item.callId, className: 'dsh-fed-pop-task' },
                    h('span', { className: 'dsh-fed-team-status', 'data-status': item.status },
                      item.status === 'ok' ? t.teamStatusOk : (item.status === 'failed' ? t.teamStatusFailed : t.teamStatusRunning)),
                    h('span', { className: 'dsh-fed-pop-task-main' },
                      `${item.peer || ''}${item.role ? ` (${item.role})` : ''} · ${String(item.text || '').slice(0, 90)}`),
                    item.endedAtText || item.startedAtText
                      ? h('span', { className: 'dsh-fed-pop-task-time' }, item.endedAtText || item.startedAtText)
                      : null))))))
      }
      return StatusCapsule
    }

    // 环境画像 → 人类可读短串（@ 候选描述 + 引用序列化共用）。
    function describeEnv(env) {
      if (!env || typeof env !== 'object') return ''
      const out = []
      for (const key of ['os', 'arch', 'language', 'runtime', 'tools']) {
        const v = env[key]
        if (v === undefined || v === null || v === '') continue
        if (Array.isArray(v)) { if (v.length) out.push(`${key}:${v.join('/')}`) }
        else out.push(`${key}:${v}`)
      }
      return out.join(' ')
    }

    // 联邦成员 @ source：把成员（含环境/能力）引进 prompt，并支持「@成员 任务」直接派活。
    // 复用官方 InputTriggerSource 契约：candidates 列成员，codec.serialize 序列化成 prompt 文本，
    // matchEnter 拦截整行提交——机制与 /goal 命令一致，可靠不走本地 agent。
    function makeMentionSource(locale) {
      let cache = { at: 0, peers: [] }
      const loadPeers = async signal => {
        // 5s 内复用缓存，避免每次敲 @ 都打 REST。
        if (Date.now() - cache.at < 5000 && cache.peers.length) return cache.peers
        try {
          const res = await fetch('/federation/peers', {
            headers: { Accept: 'application/json' }, signal,
          })
          if (!res.ok) return cache.peers
          const data = await res.json()
          const peers = Array.isArray(data?.peers) ? data.peers : []
          cache = { at: Date.now(), peers }
          return peers
        } catch { return cache.peers }
      }
      const envText = env => describeEnv(env)
      const serializeRef = (ref, signal) => {
        // ref = peerId。把成员引用序列化成一段结构化文本进 prompt，让本地 agent
        // 知道「这个成员在线、能派活、它是什么环境/工具能力」。
        const t = pick(readLocaleId(locale))
        const peer = cache.peers.find(p => p.id === ref)
        const env = peer ? envText(peer.env) : ''
      // R11：客户端纵深防御——白名单过滤后再插值，防止引号/尖括号注入结构化引用文本。
      const safeRef = String(ref ?? '').replace(/[^\w.-]/g, '').slice(0, 128)
      const safeName = String(peer?.name ?? '').replace(/[^\w.\- 一-龥]/g, '').trim().slice(0, 64)
      const lines = [
        `<federation-peer id="${safeRef}"${safeName && safeName !== safeRef ? ` name="${safeName}"` : ''}>`,
        `Online federated DSH peer (id="${safeRef}").`,
        env ? `Self-reported environment: ${env}.` : '',
        `</federation-peer>`,
      ]
        void signal
        return Promise.resolve(lines.filter(Boolean).join('\n'))
      }
      return {
        trigger: '@',
        name: 'federation',
        order: 50,
        async candidates(session, req) {
          const peers = await loadPeers(req.signal)
          const q = String(req.query || '').toLowerCase()
          return peers
            .filter(p => !q || String(p.id).toLowerCase().includes(q) || String(p.name || '').toLowerCase().includes(q))
            .map(p => {
              const env = envText(p.env)
              return {
                name: String(p.id),
                label: p.name && p.name !== p.id ? `${p.name} (${p.id})` : String(p.id),
                description: env ? `federation · ${env}` : 'federation peer',
                value: String(p.id),
              }
            })
        },
        onPick(pickEvent) {
          const peer = pickEvent.candidate?.value || pickEvent.candidate?.name
          if (!peer) return undefined
          // 插入一个结构化引用 chip；codec.serialize 会在提交时把成员引进 prompt。
          return {
            insert: {
              source: 'federation',
              ref: String(peer),
              label: String(pickEvent.candidate?.label || peer),
              clipboardText: `@${peer}`,
            },
          }
        },
        codec: {
          clipboardText: ref => `@${ref}`,
          serialize: serializeRef,
        },
        // 「@成员 任务」整行提交时拦截，直接派活给对端（不走本地 agent）。
        async matchEnter(session, line, signal, envelope) {
          void envelope
          // A3：派活会话（fed- 前缀）禁止再派活，和工具层 dispatch-loop-guard 同源；
          // 内核 InputTriggerController.project() 传 { sessionId }，兼容 id 形态。
          const sid = typeof session?.sessionId === 'string' ? session.sessionId
            : (typeof session?.id === 'string' ? session.id : '')
          if (/^fed-/i.test(sid)) return undefined
          const trimmed = String(line || '').trim()
          const m = trimmed.match(/^@([A-Za-z0-9_-]+)\s*([\s\S]*)$/)
          if (!m) return undefined
          const target = m[1]
          const task = m[2].trim()
          if (!task) return undefined // 只有 @成员没任务：不拦截，让引用进 prompt
          const peers = await loadPeers(signal)
          if (!peers.some(p => p.id === target)) return undefined // 不是联邦成员：让默认流程处理
          const t = pick(readLocaleId(locale))
          return {
            claim: {
              name: 'federation-dispatch',
              token: `@${target}`,
              hint: t.send,
              async submit(args, actx, attachments) {
                void actx; void attachments
                const promptText = String(args || '').trim()
                if (!promptText) return { kind: 'error', text: 'empty task' }
                try {
                  const res = await fetch('/federation/invoke', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      target, capability: 'agent', params: { prompt: promptText },
                      ...(sid ? { sessionId: sid } : {}),
                      ...(Array.isArray(session?.federationVia) ? { via: session.federationVia } : {}),
                    }),
                    signal,
                  })
                  const data = await res.json()
                  // 回执带绝对时间（与 federation_dispatch 工具一致）：服务端 invoke 成功/失败
                  // 两条路径都回 startedAtText/endedAtText，失败也拼上，用户要「干的情况+时间」。
                  const receipt = receiptLine(data, t)
                  const withReceipt = text => receipt ? `${text}\n${receipt}` : text
                  if (!res.ok && data?.ok !== true) {
                    const base = data?.code ? String(data.code) : `HTTP ${res.status}`
                    return { kind: 'error', text: withReceipt(base) }
                  }
                  return data?.ok
                    ? { kind: 'success', text: withReceipt(String(data.text ?? t.ok)) }
                    : { kind: 'error', text: withReceipt(String(data?.code ?? t.fail)) }
                } catch (err) {
                  return { kind: 'error', text: String(err?.message ?? t.fail) }
                }
              },
            },
          }
        },
      }
    }

    return {
      // 只静态依赖内核 baseline 服务。inputTriggers 由 ui-input-trigger 插件动态注册，
      // 写进硬依赖会在它尚未就绪时让本 fiber 激活失败（DSH 0.3.0-rc.3 实测回滚）。
      // 改在 apply 内用 ctx.inject 动态等待：缺席只降级 @ 派活，不阻塞插件激活。
      inject: ['slots'],
      apply(ctx) {
        const locale = ctx.get('locale')
        const FederationPanel = makePanel(locale)
        const CompactCapsule = makeCapsule(locale, 'compact')
        const BarCapsule = makeCapsule(locale, 'bar')
        // 动态等待 inputTriggers 服务（非 baseline，由 dsh-client-ui-input-trigger 注册）。
        // fiber 随父 ctx 一起 dispose，callback 返回的 cleanup 会注销 source。
        ctx.inject(['inputTriggers'], scope => {
          const inputTriggers = scope.inputTriggers
          if (typeof inputTriggers?.registerSource !== 'function') return
          return inputTriggers.registerSource(makeMentionSource(locale))
        })
        // 完整面板入口（root scope tab）+ 状态胶囊两处（输入框工具行左侧 + 输入框下方状态条）。
        const offTab = ctx.slots.inject('plugins.tab', () =>
          ctx.slots.register(
            {
              name: 'plugins.tab',
              id: 'dsh-federation',
              order: 8,
              label: () => pick(readLocaleId(locale)).label,
            },
            FederationPanel,
          ))
        const offInput = ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'dsh-federation-status',
              order: -8,
              label: () => pick(readLocaleId(locale)).label,
            },
            CompactCapsule,
          ))
        const offDock = ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'dsh-federation-status-bar',
              order: -8,
              label: () => pick(readLocaleId(locale)).label,
            },
            BarCapsule,
          ))
        return () => { offTab?.(); offInput?.(); offDock?.() }
      },
    }
  },
})
