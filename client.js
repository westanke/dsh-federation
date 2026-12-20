/**
 * 联邦编排面板 —— Client 半（真实数据版）。
 *
 * 注入 conversation.composer.dock：输入框下方一条紧凑胶囊（peer 数 + 状态点），
 * 点开是 popover：peer 列表 + 派活输入 + 结果。数据全部来自同源 REST /federation/*，
 * 由本插件 Host 半提供。不伪造 peer——daemon 缺席时显示「未启用」。
 *
 * 外观严格对齐 DSH Web：StateDot 的 data-state 状态点、紧凑胶囊、--dsw-alias-* 白名单 token。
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
      },
    }
    const pick = l => String(l || '').toLowerCase().startsWith('zh') ? STRINGS.zh : STRINGS.en

    function css() {
      return [
        '.dsh-fed-wrap{position:relative;display:inline-flex;max-width:100%;}',
        '.dsh-fed-card{',
        'display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;box-sizing:border-box;',
        'min-width:0;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);',
        'border-radius:8px;font-family:inherit;font-size:12px;font-weight:500;line-height:18px;',
        'white-space:nowrap;cursor:pointer;transition:background-color 160ms ease-out,border-color 160ms ease-out;',
        '}',
        '.dsh-fed-card:hover{background:var(--dsw-alias-bg-layer-2);}',
        '.dsh-fed-dot{position:relative;display:inline-block;flex:none;width:10px;height:10px;}',
        '.dsh-fed-dot::after{content:"";position:absolute;inset:20%;border-radius:50%;background:currentColor;}',
        ".dsh-fed-dot[data-state='idle']{color:var(--dsw-alias-state-idle-primary);}",
        ".dsh-fed-dot[data-state='success']{color:var(--dsw-alias-state-success-primary);}",
        ".dsh-fed-dot[data-state='warning']{color:var(--dsw-alias-state-warn-primary);}",
        ".dsh-fed-dot[data-state='error']{color:var(--dsw-alias-state-error-primary);}",
        '.dsh-fed-pop{',
        'position:absolute;bottom:34px;left:0;z-index:30;width:min(360px,86vw);max-height:70vh;overflow:auto;',
        'padding:12px;box-sizing:border-box;background:var(--dsw-alias-bg-layer-1);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:10px;',
        'box-shadow:0 8px 28px var(--dsw-alias-shadow-1,#0003);font-size:12px;line-height:18px;',
        '}',
        '.dsh-fed-h{color:var(--dsw-alias-label-primary);font-weight:600;margin-bottom:8px;}',
        '.dsh-fed-muted{color:var(--dsw-alias-label-secondary);font-size:11px;}',
        '.dsh-fed-peer{display:flex;align-items:center;gap:6px;padding:5px 7px;margin-bottom:4px;',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;cursor:pointer;}',
        '.dsh-fed-peer[data-sel="1"]{border-color:var(--dsw-alias-state-success-primary);}',
        '.dsh-fed-sel{margin:8px 0;display:flex;flex-direction:column;gap:6px;}',
        '.dsh-fed-input,.dsh-fed-ta{width:100%;box-sizing:border-box;padding:6px 8px;font-family:inherit;font-size:12px;',
        'color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-0);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;resize:vertical;}',
        '.dsh-fed-ta{min-height:56px;}',
        '.dsh-fed-btn{padding:6px 10px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;',
        'color:var(--dsw-alias-on-accent-primary,#fff);background:var(--dsw-alias-accent-primary);',
        'border:none;border-radius:7px;}',
        '.dsh-fed-btn:disabled{opacity:.5;cursor:default;}',
        '.dsh-fed-out{margin-top:8px;padding:8px;white-space:pre-wrap;word-break:break-word;',
        'max-height:200px;overflow:auto;background:var(--dsw-alias-bg-layer-0);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:7px;color:var(--dsw-alias-label-primary);}',
        '.dsh-fed-out[data-ok="0"]{color:var(--dsw-alias-state-error-primary);}',
        '.dsh-fed-tabs{display:flex;gap:4px;margin-bottom:8px;}',
        '.dsh-fed-tab{flex:1;padding:4px 0;text-align:center;font-family:inherit;font-size:11px;cursor:pointer;',
        'color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-0);',
        'border:1px solid var(--dsw-alias-border-l1);border-radius:6px;}',
        '.dsh-fed-tab[data-on="1"]{color:var(--dsw-alias-accent-primary);border-color:var(--dsw-alias-accent-primary);}',
        '.dsh-fed-msg{padding:4px 6px;margin-bottom:4px;border-radius:6px;background:var(--dsw-alias-bg-layer-0);',
        'border:1px solid var(--dsw-alias-border-l1);word-break:break-word;}',
        '.dsh-fed-msg-meta{color:var(--dsw-alias-label-secondary);font-size:10px;}',
        '.dsh-fed-room-row{display:flex;gap:4px;margin-top:6px;}',
        '@media (prefers-reduced-motion: reduce){.dsh-fed-card{transition:none;}}',
      ].join('')
    }

    function makeCard(locale) {
      function readLocaleId() {
        if (locale) {
          const snap = typeof locale.getSnapshot === 'function'
            ? locale.getSnapshot()
            : (typeof locale.getLocale === 'function' ? locale.getLocale() : null)
          if (snap && snap.active) return snap.active
        }
        return typeof navigator !== 'undefined' ? navigator.language : ''
      }

      const getJSON = async (path, body) => {
        const res = await fetch(path, body === undefined
          ? { headers: { Accept: 'application/json' } }
          : {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
        return res.json()
      }

      function FederationCard() {
        const [localeId, setLocaleId] = useState(readLocaleId)
        const [open, setOpen] = useState(false)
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
        const wrapRef = useRef(null)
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
        useEffect(() => {
          if (!open) return
          const onDoc = e => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
          }
          document.addEventListener('mousedown', onDoc)
          return () => document.removeEventListener('mousedown', onDoc)
        }, [open])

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

        const state = !available ? 'idle' : busy ? 'warning' : out ? (out.ok ? 'success' : 'error') : 'success'
        const status = !available ? t.off : `${peers.length} ${t.peers} · ${t.online}`

        return h('div', { className: 'dsh-fed-wrap', ref: wrapRef },
          h('style', null, css()),
          h('div', {
            className: 'dsh-fed-card', role: 'button', tabIndex: 0,
            'aria-expanded': open, 'data-state': state,
            onClick: () => setOpen(v => !v),
            onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(v => !v) } },
          },
            h('span', { className: 'dsh-fed-dot', 'data-state': state, 'aria-hidden': 'true' }),
            h('span', null, `${t.label} · ${status}`),
          ),
          open && h('div', { className: 'dsh-fed-pop', role: 'dialog' },
            h('div', { className: 'dsh-fed-h' }, t.label),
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
          ),
        )
      }
      return FederationCard
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const locale = ctx.get('locale')
        const FederationCard = makeCard(locale)
        return ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'dsh-federation-status', order: 8 },
            FederationCard,
          ))
      },
    }
  },
})
