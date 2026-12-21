/**
 * 联邦编排面板 —— Client 半（真实数据版）。
 *
 * 作为插件页独立 tab（plugins.tab，root scope）注册：派活 / 房间 / 文件 / 设置四个分区直接铺开，
 * 不再依赖会话级 conversation.composer.dock 槽位（该槽位在新会话声明重建时 entry 会丢失）。
 * 数据全部来自同源 REST /federation/*，由本插件 Host 半提供；daemon 缺席时显示「未启用」。
 *
 * 外观严格对齐 DSH Web：StateDot 的 data-state 状态点、紧凑胶囊、--dsw-alias-* 白名单 token。
 * 状态胶囊放输入框工具行左侧（conversation.input.left，模型选择器 conversation.input.model 之前），
 * 只显示状态点 + 节点数（极简字符），完整面板仍在 root scope 的 plugins.tab。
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
        target: 'Target', prompt: 'Task (send to peer agent)', send: 'Dispatch', sending: 'Running…',
        result: 'Result', noPeers: 'No peers connected yet.', hint: 'Send a task to another DSH agent.',
        ok: 'ok', fail: 'failed',
        cancel: 'Cancel', cancelled: 'cancelled', streaming: 'streaming…',
        context: 'Context (one per line, "assistant: …" supported)', model: 'Model (optional)',
        session: 'session',
        tabInvoke: 'Task', tabRoom: 'Room', roomHint: 'Broadcast a message to all peers.',
        roomSend: 'Send', roomEmpty: 'No messages yet.', roomTarget: 'to (optional)',
        tabFile: 'Files', fileHint: 'Send a local file to a peer; received files land in fileTransferDir.',
        filePath: 'Local file path', fileSend: 'Send file', fileEmpty: 'No received files.',
        fileFrom: 'from', fileDownload: 'Download', fileRemove: 'Delete', fileSent: 'sent',
        tabSettings: 'Settings', settingsHint: 'Only required fields are listed. Auto-detected values need no entry.',
        settingsRules: 'Linking rules — UNIQUE per node: node ID. MATCH on both ends: shared token, transport mode, rendezvous backend, network/room code, Git platform and repo. LOCAL ONLY: listen port and peer lists (port just needs to be free on this machine).',
        settingsAuto: 'Auto-detected', settingsFrom: 'source', settingsSet: 'set', settingsUnset: 'not set',
        settingsSave: 'Save', settingsSaved: 'Saved — reloading plugin…', settingsSaving: 'Saving…',
        settingsNoEditor: 'Settings cannot be saved in this profile (no config editor).',
        fPeerId: 'Node ID', fListenPort: 'Listen port', fListenHost: 'Bind address',
        fTransport: 'Transport', fAuthToken: 'Shared token', fAllowedPeers: 'Allowed peers (comma-separated)',
        fBlockedPeers: 'Blocked peers (comma-separated)',
        fRendezvousBackend: 'Rendezvous', fRendezvousUrl: 'Rendezvous URL', fRendezvousToken: 'Rendezvous token',
        fGitPlatform: 'Git platform', fGitOwner: 'Git owner', fGitRepo: 'Git repo',
        fHostId: 'Host ID', fGitToken: 'Git token', fIrohBinary: 'iroh binary', fIrohTicket: 'iroh ticket',
        fModel: 'Default model', fName: 'Display name', fSecretHint: 'leave blank to keep current',
        fCwd: 'Working directory', hCwd: '[LOCAL ONLY] Directory for dispatched agent sessions. Empty = host default. Set to your usual DSH workspace so sessions are easy to find.',
        grpBasic: 'Basic', grpNetwork: 'Network & peers', grpRendezvous: 'Discovery', grpModel: 'Models & advanced',
        grpAuto: 'Auto-detected', settingsCompact: 'Expand a section to edit. Hover a label for details.',
        // 用途说明 + 默认值：每个可设置项一行小字，默认值写进 placeholder。
        hPeerId: '[UNIQUE] Node ID of this host; must differ from every peer.',
        hName: 'Display name shown to peer nodes.', dName: 'DSH',
        hListenPort: '[LOCAL ONLY] Local TCP port. Leave blank or 0 = default 43010; only needs to be free on this machine.', dListenPort: '43010',
        hListenHost: 'Bind address. 127.0.0.1 = local only; 0.0.0.0 = all interfaces.',
        hTransport: '[MATCH BOTH] Transport mode: direct (TCP), iroh (P2P tunnel), mesh (full mesh).',
        hAllowedPeers: '[LOCAL ONLY] Peer IDs allowed to dispatch tasks; empty = accept all (unless blocked).',
        hBlockedPeers: '[LOCAL ONLY] Peer IDs to reject; takes precedence over the allow list.',
        hAuthToken: '[MATCH BOTH] Shared secret; both nodes must match exactly. Leave blank to keep.',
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
        target: '目标节点', prompt: '任务（发给对端 agent）', send: '派活', sending: '执行中…',
        result: '结果', noPeers: '暂无已连接节点。', hint: '把任务派给另一台 DSH 的 agent。',
        ok: '完成', fail: '失败',
        cancel: '取消', cancelled: '已取消', streaming: '流式接收中…',
        context: '上下文（每行一条，可写「assistant: 文本」）', model: '模型（可选，留空用默认）',
        session: '会话',
        tabInvoke: '派活', tabRoom: '房间', roomHint: '给所有节点广播一条消息。',
        roomSend: '发送', roomEmpty: '暂无消息。', roomTarget: '目标（可选）',
        tabFile: '文件', fileHint: '发本机文件给对端；收到的文件保存在 fileTransferDir。',
        filePath: '本机文件路径', fileSend: '发送文件', fileEmpty: '暂无收到的文件。',
        fileFrom: '来自', fileDownload: '下载', fileRemove: '删除', fileSent: '已发送',
        tabSettings: '设置', settingsHint: '只列出必要的项；能自动获取的无需填写。',
        settingsRules: '联机规则 —— 每台主机必须不同：节点 ID。互相通信的两端必须一致：共享密钥、传输模式、会合方式、房间码/网络、Git 平台与仓库。本机设置即可：监听端口和节点名单（端口只要本机不冲突）。',
        settingsAuto: '自动获取', settingsFrom: '来源', settingsSet: '已设置', settingsUnset: '未设置',
        settingsSave: '保存', settingsSaved: '已保存，正在重载插件…', settingsSaving: '保存中…',
        settingsNoEditor: '当前环境无法保存设置（无配置编辑器）。',
        fPeerId: '节点 ID', fListenPort: '监听端口', fListenHost: '绑定地址',
        fTransport: '传输模式', fAuthToken: '共享密钥', fAllowedPeers: '节点白名单（逗号分隔）',
        fBlockedPeers: '节点黑名单（逗号分隔）',
        fRendezvousBackend: '会合方式', fRendezvousUrl: '会合服务地址', fRendezvousToken: '会合令牌',
        fGitPlatform: 'Git 平台', fGitOwner: 'Git 所有者', fGitRepo: 'Git 仓库',
        fHostId: '主机 ID', fGitToken: 'Git 令牌', fIrohBinary: 'iroh 程序', fIrohTicket: 'iroh ticket',
        fModel: '默认模型', fName: '显示名称', fSecretHint: '留空表示保持不变',
        fCwd: '工作目录', hCwd: '【本机设置】派活会话落在哪个目录。留空 = 跟随宿主默认；建议填你常用的 DSH 工作目录，会话更容易找到。',
        grpBasic: '基本', grpNetwork: '网络与节点', grpRendezvous: '会合发现', grpModel: '模型与高级',
        grpAuto: '自动获取', settingsCompact: '展开分组编辑；鼠标悬停字段名看说明。',
        // 用途说明 + 默认值：每个可设置项一行小字，默认值写进 placeholder。
        hPeerId: '【每台唯一】本主机的节点 ID，必须与其它节点都不同。',
        hName: '对端节点看到的显示名称。', dName: 'DSH',
        hListenPort: '【本机设置】联邦 daemon 的本地 TCP 端口；留空或 0 = 默认 43010（非常用端口）。同机多实例需各自不同。', dListenPort: '43010',
        hListenHost: '绑定地址。127.0.0.1 = 仅本机；0.0.0.0 = 所有网卡。',
        hTransport: '【两端一致】传输模式：direct（TCP）/ iroh（P2P 隧道）/ mesh（全互联）。互相通信的节点用同一模式。',
        hAllowedPeers: '【本机设置】允许派活的对端节点 ID，逗号分隔；留空 = 接收所有（黑名单仍生效）。',
        hBlockedPeers: '【本机设置】拒绝连接的节点 ID，逗号分隔；优先于白名单。',
        hAuthToken: '【两端一致】共享密钥，互相通信的节点必须完全相同；留空表示保持不变。',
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
        '.dsh-fed-peer{display:flex;align-items:center;gap:6px;padding:5px 7px;margin-bottom:4px;',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;cursor:pointer;}',
        '.dsh-fed-peer[data-sel="1"]{border-color:var(--dsw-alias-state-success-primary);}',
        '.dsh-fed-sel{margin:8px 0;display:flex;flex-direction:column;gap:6px;}',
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
        '.dsh-fed-tabs{display:flex;gap:4px;margin-bottom:8px;}',
        '.dsh-fed-tab{flex:1;padding:4px 0;text-align:center;font-family:inherit;font-size:11px;cursor:pointer;',
        'color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:6px;}',
        '.dsh-fed-tab[data-on="1"]{color:var(--dsw-alias-brand-primary,#2563eb);border-color:var(--dsw-alias-brand-primary,#2563eb);}',
        '.dsh-fed-msg{padding:4px 6px;margin-bottom:4px;border-radius:6px;background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);word-break:break-word;}',
        '.dsh-fed-msg-meta{color:var(--dsw-alias-label-secondary);font-size:10px;}',
        '.dsh-fed-room-row{display:flex;gap:4px;margin-top:6px;}',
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
        // 状态胶囊：输入框工具行内联小徽标（模型选择器之前），只占位一行高、不抢点击。
        '.dsh-fed-capsule{display:inline-flex;align-items:center;gap:4px;',
        'user-select:none;white-space:nowrap;font-size:12px;',
        'color:var(--dsw-alias-label-secondary);}',
        '.dsh-fed-capsule-count{font-variant-numeric:tabular-nums;}',
        // 输入框下方状态条上的原版本胶囊：带底色边框的完整样式。
        '.dsh-fed-capsule-bar{gap:6px;padding:3px 9px;',
        'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:999px;}',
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

      // 用途说明小字：每个可设置项一行，跟在 label 后面。
      const hintEl = text => h('div', { className: 'dsh-fed-muted', style: { margin: '2px 0 4px' } }, text)

      function FederationPanel() {
        const [localeId, setLocaleId] = useState(() => readLocaleId(locale))
        const [peers, setPeers] = useState([])
        const [available, setAvailable] = useState(false)
        const [target, setTarget] = useState('')
        const [prompt, setPrompt] = useState('')
        const [contextText, setContextText] = useState('')
        const [modelText, setModelText] = useState('')
        const [busy, setBusy] = useState(false)
        const [out, setOut] = useState(null)
        const [tab, setTab] = useState('invoke')
        const [messages, setMessages] = useState([])
        const [roomText, setRoomText] = useState('')
        const [roomTarget, setRoomTarget] = useState('')
        const [files, setFiles] = useState([])
        const [filePath, setFilePath] = useState('')
        const [fileOut, setFileOut] = useState(null)
        const [fileBusy, setFileBusy] = useState(false)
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
            setTarget(cur => (cur && d.peers?.some(p => p.id === cur)) ? cur : (d.peers?.[0]?.id ?? ''))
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
        // 流式派活：读 SSE，逐 chunk 更新结果；start 事件带回 callId 供取消。
        const dispatch = async () => {
          if (!target || !prompt.trim() || busy) return
          setBusy(true)
          setOut({ ok: true, text: '', callId: '' })
          const params = { prompt: prompt.trim() }
          if (contextText.trim()) {
            params.context = contextText.trim().split('\n').filter(l => l.trim()).map(line => {
              const m = line.match(/^(user|assistant|system)\s*[:：]\s*(.+)$/i)
              return m
                ? { role: m[1].toLowerCase(), text: m[2] }
                : { role: 'user', text: line.trim() }
            })
          }
          if (modelText.trim()) params.model = modelText.trim()
          try {
            const res = await fetch('/federation/invoke/stream', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ target, capability: 'agent', params }),
            })
            const reader = res.body?.getReader()
            if (!reader) throw new Error('stream-unavailable')
            const decoder = new TextDecoder()
            let buf = ''; let text = ''; let done = null; let callId = ''
            while (true) {
              const { value, done: end } = await reader.read()
              if (end) break
              buf += decoder.decode(value, { stream: true })
              const parts = buf.split('\n\n')
              buf = parts.pop() ?? ''
              for (const part of parts) {
                const line = part.split('\n').find(l => l.startsWith('data: '))
                if (!line) continue
                let ev
                try { ev = JSON.parse(line.slice(6)) } catch { continue }
                if (ev.kind === 'start') {
                  callId = ev.callId || ''
                  setOut({ ok: true, text: '', callId })
                } else if (ev.kind === 'chunk') {
                  text += ev.text || ''
                  setOut({ ok: true, text, callId })
                } else if (ev.kind === 'done') {
                  done = ev
                }
              }
            }
            if (done) {
              const finalText = done.ok === true
                ? (done.text || text || '(empty)')
                : (done.code === 'cancelled' ? t.cancelled : (done.code || t.fail))
              setOut({
                ok: done.ok === true, text: finalText,
                callId: done.callId || callId,
                sessionId: done.sessionId || '',
                model: done.model || '',
              })
            }
          } catch (e) {
            setOut({ ok: false, text: String(e?.message ?? 'failed') })
          } finally {
            setBusy(false)
          }
        }

        const cancelInvoke = async () => {
          const callId = out?.callId
          if (!callId) return
          try {
            await fetch('/federation/invoke/cancel', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callId }),
            })
            // 服务端 cancel 会让 SSE 收到 done(cancelled)，状态由那条事件收敛。
          } catch { /* 取消失败：等待正常结束/超时 */ }
        }

        const refreshRoom = useCallback(async () => {
          try {
            const d = await getJSON('/federation/room/messages')
            setMessages(Array.isArray(d.messages) ? d.messages : [])
          } catch { /* 房间不可用时保持空 */ }
        }, [])
        useEffect(() => {
          if (!open || tab !== 'room') return
          refreshRoom()
          const id = setInterval(refreshRoom, 3000)
          return () => clearInterval(id)
        }, [open, tab, refreshRoom])

        const sendRoom = async () => {
          if (!roomText.trim()) return
          const text = roomText.trim()
          setRoomText('')
          try {
            await getJSON('/federation/room/send', {
              roomId: 'default', text, ...(roomTarget.trim() ? { target: roomTarget.trim() } : {}),
            })
            refreshRoom()
          } catch { /* 发送失败：下一次轮询会体现 */ }
        }

        const refreshFiles = useCallback(async () => {
          try {
            const d = await getJSON('/federation/file/list')
            setFiles(Array.isArray(d.files) ? d.files : [])
          } catch { /* 文件面不可用时保持空 */ }
        }, [])
        useEffect(() => {
          if (!open || tab !== 'file') return
          refreshFiles()
          const id = setInterval(refreshFiles, 3000)
          return () => clearInterval(id)
        }, [open, tab, refreshFiles])

        const sendFile = async () => {
          if (!target || !filePath.trim() || fileBusy) return
          setFileBusy(true)
          setFileOut({ ok: true, text: '' })
          try {
            const d = await getJSON('/federation/file/send', { target, path: filePath.trim() })
            setFileOut(d)
            setFilePath('')
            refreshFiles()
          } catch (e) {
            setFileOut({ ok: false, code: String(e?.message ?? 'failed') })
          } finally { setFileBusy(false) }
        }

        const removeFile = async name => {
          try {
            await getJSON('/federation/file/remove', { name })
            refreshFiles()
          } catch { /* 下一次轮询会体现 */ }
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
          if (!open || tab !== 'settings') return
          refreshConfig()
        }, [open, tab, refreshConfig])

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

        const state = !available ? 'idle' : busy ? 'warning' : out ? (out.ok ? 'success' : 'error') : 'success'
        const status = !available ? t.off : `${peers.length} ${t.peers} · ${t.online}`

        return h('div', { className: 'dsh-fed-wrap' },
          h('style', null, css()),
          h('div', { className: 'dsh-fed-h' },
            h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
            ' ', `${t.label} · ${status}`),
          h('div', { className: 'dsh-fed-tabs' },
            h('div', {
              className: 'dsh-fed-tab', 'data-on': tab === 'invoke' ? '1' : '0',
              onClick: () => setTab('invoke'),
            }, t.tabInvoke),
            h('div', {
              className: 'dsh-fed-tab', 'data-on': tab === 'room' ? '1' : '0',
              onClick: () => setTab('room'),
            }, t.tabRoom),
            h('div', {
              className: 'dsh-fed-tab', 'data-on': tab === 'file' ? '1' : '0',
              onClick: () => setTab('file'),
            }, t.tabFile),
            h('div', {
              className: 'dsh-fed-tab', 'data-on': tab === 'settings' ? '1' : '0',
              onClick: () => setTab('settings'),
            }, t.tabSettings),
          ),
          tab === 'invoke' && h('div', { className: 'dsh-fed-muted' }, t.hint),
          tab === 'invoke' && (peers.length === 0
            ? h('div', { className: 'dsh-fed-muted', style: { marginTop: 8 } }, t.noPeers)
            : h('div', { style: { marginTop: 8 } }, peers.map(p =>
              h('div', {
                key: p.id, className: 'dsh-fed-peer', 'data-sel': target === p.id ? '1' : '0',
                onClick: () => setTarget(p.id),
              },
                h('span', { className: 'dsh-fed-dot', 'data-state': p.online ? 'success' : 'idle' }),
                h('span', null, p.name || p.id),
                h('span', { className: 'dsh-fed-muted', style: { marginLeft: 'auto' } },
                  (p.capabilities || []).join(', ')),
              )))),
          tab === 'invoke' && available && h('div', { className: 'dsh-fed-sel' },
            h('input', {
              className: 'dsh-fed-input', value: target, readOnly: true,
              'aria-label': t.target, placeholder: t.target,
            }),
            h('textarea', {
              className: 'dsh-fed-ta', value: prompt, 'aria-label': t.prompt,
              placeholder: t.prompt, onChange: e => setPrompt(e.target.value),
            }),
            h('textarea', {
              className: 'dsh-fed-ta', value: contextText, 'aria-label': t.context,
              placeholder: t.context, onChange: e => setContextText(e.target.value),
              style: { minHeight: 44 },
            }),
            h('input', {
              className: 'dsh-fed-input', value: modelText, 'aria-label': t.model,
              placeholder: t.model, onChange: e => setModelText(e.target.value),
            }),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('button', {
                className: 'dsh-fed-btn', disabled: busy || !target || !prompt.trim(),
                onClick: dispatch,
              }, busy ? t.sending : t.send),
              busy && h('button', {
                className: 'dsh-fed-btn', onClick: cancelInvoke,
                style: { background: 'var(--dsw-alias-state-error-primary, #c0392b)' },
              }, t.cancel)),
            busy && h('div', { className: 'dsh-fed-muted' }, t.streaming),
          ),
          tab === 'invoke' && out && h('div', {
            className: 'dsh-fed-out', 'data-ok': out.ok ? '1' : '0',
          }, [
            `${out.ok ? t.ok : t.fail}: ${out.text}`,
            out.sessionId ? h('div', { className: 'dsh-fed-muted' },
              `${t.session}: ${out.sessionId}`) : null,
            out.model ? h('div', { className: 'dsh-fed-muted' }, `model: ${out.model}`) : null,
          ]),
          tab === 'room' && h('div', null,
            h('div', { className: 'dsh-fed-muted' }, t.roomHint),
            h('div', { style: { marginTop: 6, maxHeight: 140, overflow: 'auto' } },
              messages.length === 0
                ? h('div', { className: 'dsh-fed-muted', style: { marginTop: 4 } }, t.roomEmpty)
                : messages.map((m, i) =>
                  h('div', { key: `${m.sequence}-${i}`, className: 'dsh-fed-msg' },
                    h('div', { className: 'dsh-fed-msg-meta' },
                      `${m.peerId || m.name || '?'} · ${m.roomId || 'default'}`),
                    h('div', null, m.text)))),
            h('div', { className: 'dsh-fed-room-row' },
              h('input', {
                className: 'dsh-fed-input', value: roomTarget,
                'aria-label': t.roomTarget, placeholder: t.roomTarget,
                onChange: e => setRoomTarget(e.target.value),
              }),
              h('button', {
                className: 'dsh-fed-btn', disabled: !roomText.trim(),
                onClick: sendRoom,
              }, t.roomSend),
            ),
                h('textarea', {
                  className: 'dsh-fed-ta', value: roomText, 'aria-label': t.roomHint,
                  placeholder: t.roomHint, onChange: e => setRoomText(e.target.value),
                }),
            ),
          tab === 'file' && h('div', null,
            h('div', { className: 'dsh-fed-muted' }, t.fileHint),
            h('div', { style: { marginTop: 6, maxHeight: 140, overflow: 'auto' } },
              files.length === 0
                ? h('div', { className: 'dsh-fed-muted', style: { marginTop: 4 } }, t.fileEmpty)
                : files.map(f =>
                  h('div', { key: f.name, className: 'dsh-fed-msg' },
                    h('div', { className: 'dsh-fed-msg-meta' },
                      `${f.name} · ${Math.round((f.size || 0) / 1024)}KB · ${t.fileFrom} ${f.from || '?'}`),
                    h('div', { style: { display: 'flex', gap: 8, marginTop: 2 } },
                      h('a', {
                        href: `/federation/file/download?name=${encodeURIComponent(f.name)}`,
                        className: 'dsh-fed-muted',
                      }, t.fileDownload),
                      h('span', {
                        className: 'dsh-fed-muted', role: 'button',
                        style: { cursor: 'pointer' },
                        onClick: () => removeFile(f.name),
                      }, t.fileRemove),
                    )))),
            h('div', { style: { marginTop: 6, display: 'flex', gap: 6 } },
              h('input', {
                className: 'dsh-fed-input', value: filePath, 'aria-label': t.filePath,
                placeholder: t.filePath, onChange: e => setFilePath(e.target.value),
              }),
              h('button', {
                className: 'dsh-fed-btn', disabled: fileBusy || !target || !filePath.trim(),
                onClick: sendFile,
              }, fileBusy ? t.sending : t.fileSend),
            ),
            fileOut && h('div', {
              className: 'dsh-fed-out', 'data-ok': fileOut.ok ? '1' : '0',
            }, fileOut.ok
              ? `${t.fileSent}: ${fileOut.name || ''}${fileOut.size ? ` (${Math.round(fileOut.size / 1024)}KB)` : ''}`
              : `${t.fail}: ${fileOut.code || 'runtime-error'}`),
          ),
          tab === 'settings' && h('div', null,
            h('div', { className: 'dsh-fed-muted' }, t.settingsCompact),
            !cfg
              ? h('div', { className: 'dsh-fed-muted', style: { marginTop: 8 } }, t.off)
              : h('div', { style: { marginTop: 8 } },
                // 保存按钮置顶，展开分组即可编辑，不用滚到底。
                h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 } },
                  h('button', {
                    className: 'dsh-fed-btn', disabled: cfgBusy, onClick: saveConfig,
                  }, cfgBusy ? t.settingsSaving : t.settingsSave),
                  cfgOut && h('div', {
                    className: 'dsh-fed-out', 'data-ok': cfgOut.ok ? '1' : '0',
                    style: { marginTop: 0, flex: 1 },
                  }, cfgOut.text)),
                // 联机规则（折叠，默认收起：老用户不用每次看）。
                h('details', { className: 'dsh-fed-grp' },
                  h('summary', null, t.settingsRules),
                  h('div', { className: 'dsh-fed-grp-body dsh-fed-muted' }, t.settingsRules)),
                // ── 基本 ──
                h('details', { className: 'dsh-fed-grp', open: true },
                  h('summary', null, t.grpBasic),
                  h('div', { className: 'dsh-fed-grp-body' },
                    h('div', { className: 'dsh-fed-field' },
                      h('label', null, t.fPeerId),
                      hintEl(t.hPeerId),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.peerId ?? '',
                        'aria-label': t.fPeerId, onChange: e => setCfgField('peerId', e.target.value),
                      })),
                    // 工作目录：让派活会话落在 DSH 常用目录，与宿主默认一致、便于查找。
                    h('div', { className: 'dsh-fed-field' },
                      h('label', null, t.fCwd),
                      hintEl(`${t.hCwd} ${t.settingsFrom}=${cfg.auto?.cwdSource?.source || '—'}：${cfg.auto?.cwdSource?.value || '—'}`),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.cwd ?? '',
                        placeholder: cfg.auto?.cwdSource?.value || '',
                        'aria-label': t.fCwd, onChange: e => setCfgField('cwd', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      h('label', null, t.fListenPort),
                      hintEl(t.hListenPort),
                      h('input', {
                        className: 'dsh-fed-input', type: 'number', min: 0, max: 65535,
                        value: cfgDraft.listenPort || '', placeholder: t.dListenPort,
                        'aria-label': t.fListenPort,
                        onChange: e => setCfgField('listenPort', Number(e.target.value)),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      h('label', null, t.fListenHost),
                      hintEl(t.hListenHost),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.listenHost ?? '127.0.0.1', placeholder: '127.0.0.1',
                        'aria-label': t.fListenHost, onChange: e => setCfgField('listenHost', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-selrow' },
                      h('label', null, t.fTransport),
                      hintEl(t.hTransport),
                      h('select', {
                        value: cfgDraft.transportMode ?? 'iroh',
                        'aria-label': t.fTransport,
                        onChange: e => setCfgField('transportMode', e.target.value),
                      }, ['direct', 'iroh', 'mesh'].map(m => h('option', { key: m, value: m }, m)))),
                    (cfgDraft.transportMode === 'iroh' || cfgDraft.transportMode === 'mesh')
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
                      h('label', null, `${t.fAllowedPeers}`),
                      hintEl(t.hAllowedPeers),
                      h('input', {
                        className: 'dsh-fed-input',
                        value: Array.isArray(cfgDraft.allowedPeers) ? cfgDraft.allowedPeers.join(', ') : (cfgDraft.allowedPeers ?? ''),
                        'aria-label': t.fAllowedPeers,
                        onChange: e => setCfgField('allowedPeers', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      h('label', null, `${t.fBlockedPeers}`),
                      hintEl(t.hBlockedPeers),
                      h('input', {
                        className: 'dsh-fed-input',
                        value: Array.isArray(cfgDraft.blockedPeers) ? cfgDraft.blockedPeers.join(', ') : (cfgDraft.blockedPeers ?? ''),
                        'aria-label': t.fBlockedPeers,
                        onChange: e => setCfgField('blockedPeers', e.target.value),
                      })),
                    h('div', { className: 'dsh-fed-field' },
                      h('label', null, `${t.fAuthToken}（${t.fSecretHint}）`),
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
                      h('label', null, t.fRendezvousBackend),
                      hintEl(t.hRendezvousBackend),
                      h('select', {
                        value: cfgDraft.rendezvousBackend ?? 'git',
                        'aria-label': t.fRendezvousBackend,
                        onChange: e => setCfgField('rendezvousBackend', e.target.value),
                      }, ['http', 'git'].map(m => h('option', { key: m, value: m }, m)))),
                    cfgDraft.rendezvousBackend === 'http' && h('div', { className: 'dsh-fed-field' },
                      h('label', null, t.fRendezvousUrl),
                      hintEl(t.hRendezvousUrl),
                      h('input', {
                        className: 'dsh-fed-input', value: cfgDraft.rendezvousUrl ?? '',
                        'aria-label': t.fRendezvousUrl, onChange: e => setCfgField('rendezvousUrl', e.target.value),
                      })),
                    cfgDraft.rendezvousBackend === 'http' && h('div', { className: 'dsh-fed-field' },
                      h('label', null, `${t.fRendezvousToken}（${t.fSecretHint}）`),
                      hintEl(t.hRendezvousToken),
                      h('input', {
                        className: 'dsh-fed-input', type: 'password', autoComplete: 'new-password',
                        value: cfgSecrets.rendezvousToken ?? '',
                        placeholder: cfg.secrets?.rendezvousToken ? t.settingsSet : t.settingsUnset,
                        'aria-label': t.fRendezvousToken,
                        onChange: e => setCfgSecret('rendezvousToken', e.target.value),
                      })),
                    cfgDraft.rendezvousBackend === 'git' && h('div', null,
                      h('div', { className: 'dsh-fed-gitrow' },
                        h('div', null,
                          h('label', null, t.fGitPlatform),
                          hintEl(t.hGitPlatform),
                          h('select', {
                            value: cfgDraft.gitPlatform ?? 'gitee',
                            'aria-label': t.fGitPlatform,
                            onChange: e => setCfgField('gitPlatform', e.target.value),
                          }, ['gitee', 'github', 'atomgit'].map(m => h('option', { key: m, value: m }, m)))),
                        h('div', null,
                          h('label', null, `${t.fGitToken}`),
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
                      h('label', null, t.fModelChain),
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
                    h('div', { className: 'dsh-fed-auto' },
                      `${t.fGitOwner}: ${cfg.auto?.gitOwner?.value || '—'} · ${t.settingsFrom}=${cfg.auto?.gitOwner?.source || '—'}`),
                    h('div', { className: 'dsh-fed-auto' },
                      `${t.fHostId}: ${cfg.auto?.hostId?.value ?? '—'} · ${t.settingsFrom}=${cfg.auto?.hostId?.source || '—'}`),
                    h('div', { className: 'dsh-fed-auto' },
                      `${t.fGitToken}: ${cfg.auto?.gitToken?.configured ? t.settingsSet : t.settingsUnset} · ${t.settingsFrom}=${cfg.auto?.gitToken?.source || '—'}`),
                    h('div', { className: 'dsh-fed-auto' },
                      `${t.fIrohBinary}: ${cfg.auto?.irohBinary?.value ?? '—'} · ${t.settingsFrom}=${cfg.auto?.irohBinary?.source || '—'}`),
                    h('div', { className: 'dsh-fed-auto' },
                      `${t.fIrohTicket}: ${cfg.auto?.irohTicket?.configured ? t.settingsSet : t.settingsUnset} · ${t.settingsFrom}=${cfg.auto?.irohTicket?.source || '—'}`),
                    h('div', { className: 'dsh-fed-auto' },
                      `${t.fModel}: ${cfg.auto?.model?.provider ?? '—'} / ${cfg.auto?.model?.model ?? '—'}`),
                  )),
              )),
        )
      }
      return FederationPanel
    }

    // 状态胶囊两处显示（同一份数据、两种呈现）：
    //   ① 输入框工具行左侧 conversation.input.left（模型选择器之前）：精简版，只显示状态点 + 节点数。
    //   ② 输入框下方状态条 conversation.composer.dock：原版本，显示状态点 + 「联邦网络 · N 节点」。
    // 两者都是 session scope 槽位，新会话重建时可能要重新注册——但胶囊是纯展示（非入口），
    // 完整面板入口仍在 root scope 的 plugins.tab，不受影响；丢胶囊最多是看不到数字，不影响派活。
    function makeCapsule(locale, variant) {
      function StatusCapsule() {
        const [localeId, setLocaleId] = useState(() => readLocaleId(locale))
        const [peers, setPeers] = useState([])
        const [available, setAvailable] = useState(false)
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
            } catch { if (alive) { setAvailable(false); setPeers([]) } }
          }
          refresh()
          const id = setInterval(refresh, 5000)
          return () => { alive = false; clearInterval(id) }
        }, [])
        const state = !available ? 'warning' : (peers.length ? 'success' : 'idle')
        return h('div', {
          className: variant === 'bar' ? 'dsh-fed-capsule dsh-fed-capsule-bar' : 'dsh-fed-capsule',
          title: `${t.label} · ${peers.length} ${t.peers}`,
        },
          h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
          variant === 'bar'
            ? h('span', { className: 'dsh-fed-capsule-label' }, `${t.label} · ${peers.length} ${t.peers}`)
            : h('span', { className: 'dsh-fed-capsule-count' }, String(peers.length)))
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
        const lines = [
          `<federation-peer id="${ref}"${peer?.name && peer.name !== ref ? ` name="${peer.name}"` : ''}>`,
          `Online federated DSH peer. Dispatch tasks with the federation_dispatch tool (target="${ref}").`,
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
          void session; void envelope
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
                    body: JSON.stringify({ target, capability: 'agent', params: { prompt: promptText } }),
                    signal,
                  })
                  if (!res.ok) return { kind: 'error', text: `HTTP ${res.status}` }
                  const data = await res.json()
                  return data?.ok
                    ? { kind: 'success', text: String(data.text ?? t.ok) }
                    : { kind: 'error', text: String(data?.code ?? t.fail) }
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
