#!/usr/bin/env node
/**
 * dsh-federation 命令行运维工具（只读为主，派活/取消/房间发送需显式调用）。
 *
 * 用法：
 *   node cli.mjs [--base http://HOST:PORT] <command> [args...]
 *
 * 命令：
 *   status | peers            查看 peer 与传输状态
 *   health                    健康诊断（任务/房间/审计统计）
 *   diagnostics               配置逐项体检（error/warn 可直接看到修复建议）
 *   invoke TARGET PROMPT      派活（一次性返回）
 *   stream TARGET PROMPT      流式派活（逐 chunk 实时打印）
 *   cancel CALLID             取消在途派活
 *   batch T1,T2 PROMPT        批量派活
 *   room send TEXT [--to PEER] 房间广播/单发
 *   room messages [--replay]  查看房间消息
 *   history [--limit N]       派活历史
 *   progress [TARGET [CALLID]]  会话进度（不带 TARGET=本机快照；带 TARGET=查对端 daemon）
 *   audit [--limit N]         安全审计事件
 *   model [set K=V ...]        查看/调整默认模型（K=provider|model|reasoningEffort）
 *   file list                  查看收到的文件
 *   file send TARGET PATH      发送本机文件给对端
 *   file remove NAME           删除收到的文件
 *   ticket                    iroh/mesh 当前 ticket
 *
 * --base 默认取 DSH_BASE 环境变量，再退回 http://127.0.0.1:3090。
 */

const args = process.argv.slice(2)
let base = process.env.DSH_BASE || 'http://127.0.0.1:3090'
if (args[0] === '--base') { base = args[1]; args.splice(0, 2) }
base = base.replace(/\/+$/, '')

const cmd = args[0] ?? 'status'
const rest = args.slice(1)

const get = async path => {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } })
  return res.json()
}
const post = async (path, body) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  return res.json()
}
const out = value => console.log(JSON.stringify(value, null, 2))
const fail = message => { console.error(`ERROR ${message}`); process.exitCode = 1 }

try {
  switch (cmd) {
    case 'peers':
    case 'status': {
      const d = await get('/federation/peers')
      if (!d.available) { console.log('联邦未启用'); break }
      console.log(`self: ${d.self?.id} (${d.self?.name})`)
      console.log(`transport: ${d.transport?.mode}${d.transport?.role ? `:${d.transport.role}` : ''}`)
      console.log(`peers: ${d.peers?.length ?? 0}`)
      for (const p of d.peers ?? []) {
        console.log(`  ${p.online ? '●' : '○'} ${p.id} ${p.name ?? ''} [${(p.capabilities ?? []).join(',')}]`)
      }
      break
    }
    case 'health': {
      const d = await get('/federation/health')
      console.log(`healthy-ish: peers=${d.peers?.count} pending=${d.tasks?.pending} queued=${d.tasks?.queued}`)
      console.log(`tasks: total=${d.tasks?.total} ok=${d.tasks?.ok} failed=${d.tasks?.failed} avg=${d.tasks?.avgDurationMs}ms`)
      console.log(`room: buffered=${d.room?.buffered} rooms=${(d.room?.rooms ?? []).join(',') || '-'}`)
      console.log(`audit: ${JSON.stringify(d.audit?.stats ?? {})}`)
      console.log(`uptime: ${Math.round((d.uptimeMs ?? 0) / 1000)}s`)
      break
    }
    case 'diagnostics': {
      const d = await get('/federation/diagnostics')
      console.log(`healthy=${d.healthy} errors=${d.errors} warnings=${d.warnings}`)
      for (const c of d.checks ?? []) {
        const mark = c.level === 'ok' ? '✓' : c.level === 'warn' ? '!' : '✗'
        console.log(`${mark} ${c.name}: ${c.message}${c.fix ? ` → ${c.fix}` : ''}`)
      }
      if (!d.healthy) process.exitCode = 1
      break
    }
    case 'invoke': {
      const [target, ...promptParts] = rest
      if (!target || !promptParts.length) { fail('用法: invoke TARGET PROMPT'); break }
      out(await post('/federation/invoke', {
        target, capability: 'agent', params: { prompt: promptParts.join(' ') },
      }))
      break
    }
    case 'stream': {
      const [target, ...promptParts] = rest
      if (!target || !promptParts.length) { fail('用法: stream TARGET PROMPT'); break }
      const res = await fetch(`${base}/federation/invoke/stream`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, capability: 'agent', params: { prompt: promptParts.join(' ') } }),
      })
      if (!res.body) { fail('服务端不支持流式响应'); break }
      const reader = res.body.getReader(); const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const parts = buf.split('\n\n'); buf = parts.pop() ?? ''
        for (const part of parts) {
          const line = part.split('\n').find(l => l.startsWith('data: '))
          if (!line) continue
          let ev
          try { ev = JSON.parse(line.slice(6)) } catch { continue }
          if (ev.kind === 'start') console.log(`callId: ${ev.callId}`)
          else if (ev.kind === 'chunk') process.stdout.write(ev.text ?? '')
          else if (ev.kind === 'done') {
            console.log(`\ndone: ${ev.ok ? 'ok' : (ev.code ?? 'failed')}`)
            if (!ev.ok) process.exitCode = 1
          }
        }
      }
      break
    }
    case 'cancel': {
      if (!rest[0]) { fail('用法: cancel CALLID'); break }
      out(await post('/federation/invoke/cancel', { callId: rest[0] }))
      break
    }
    case 'batch': {
      const [targets, ...promptParts] = rest
      if (!targets || !promptParts.length) { fail('用法: batch T1,T2 PROMPT'); break }
      out(await post('/federation/invoke/batch', {
        targets: targets.split(',').map(s => s.trim()).filter(Boolean),
        capability: 'agent', params: { prompt: promptParts.join(' ') },
      }))
      break
    }
    case 'room': {
      if (rest[0] === 'send') {
        const toIdx = rest.indexOf('--to')
        const target = toIdx >= 0 ? rest[toIdx + 1] : undefined
        const text = rest.slice(1)
          .filter((_, i) => toIdx < 0 || (i !== toIdx - 1 && i !== toIdx))
          .join(' ')
        out(await post('/federation/room/send', {
          roomId: 'default', text, ...(target ? { target } : {}),
        }))
      } else if (rest[0] === 'messages') {
        const suffix = rest.includes('--replay') ? '?replay=1' : ''
        out(await get(`/federation/room/messages${suffix}`))
      } else fail('用法: room send TEXT [--to PEER] | room messages [--replay]')
      break
    }
    case 'history': {
      const limitIdx = rest.indexOf('--limit')
      const limit = limitIdx >= 0 ? rest[limitIdx + 1] : '50'
      out(await get(`/federation/invoke/history?limit=${limit}`))
      break
    }
    case 'audit': {
      const limitIdx = rest.indexOf('--limit')
      const limit = limitIdx >= 0 ? rest[limitIdx + 1] : '50'
      out(await get(`/federation/audit?limit=${limit}`))
      break
    }
    case 'progress': {
      const [target, callId] = rest
      if (!target) {
        // 本机快照：GET /federation/status
        out(await get('/federation/status'))
      } else {
        out(await post('/federation/status', { target, ...(callId ? { callId } : {}) }))
      }
      break
    }
    case 'ticket': out(await get('/federation/iroh-ticket')); break
    case 'file': {
      if (rest[0] === 'list') out(await get('/federation/file/list'))
      else if (rest[0] === 'send') {
        const [, target, filePath] = rest
        if (!target || !filePath) { fail('用法: file send TARGET PATH'); break }
        out(await post('/federation/file/send', { target, path: filePath }))
      } else if (rest[0] === 'remove') {
        if (!rest[1]) { fail('用法: file remove NAME'); break }
        out(await post('/federation/file/remove', { name: rest[1] }))
      } else fail('用法: file list | file send TARGET PATH | file remove NAME')
      break
    }
    case 'model': {
      if (rest[0] === 'set') {
        const patch = {}
        for (const kv of rest.slice(1)) {
          const idx = kv.indexOf('=')
          if (idx < 0) continue
          const k = kv.slice(0, idx)
          if (['provider', 'model', 'reasoningEffort'].includes(k)) patch[k] = kv.slice(idx + 1)
        }
        out(await post('/federation/model', patch))
      } else out(await get('/federation/model'))
      break
    }
    default:
      fail(`未知命令: ${cmd}（用 status/health/diagnostics/invoke/stream/cancel/batch/room/history/progress/audit/model/file/ticket）`)
  }
} catch (err) {
  fail(err?.message ?? String(err))
}
