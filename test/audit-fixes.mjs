/**
 * 源码审查隐患全修回归（2026-12-22，issue 本地留档）。
 *
 * 覆盖本次修复中可独立验证的纯函数/静态契约：
 *   - S2  isHighRisk 兼容版本化能力位（file-v1 → file）
 *   - M4  decryptLine strict 模式拒绝明文帧
 *   - M3/W2 safeFileName 拒绝 Windows 保留设备名（含扩展名）
 *   - M1  源码含 sha 双源一致判据
 *   - M7  extractAssistantText 只取最后一条 assistant 正文（运行态）
 *   - M8  via 全链去重 + 硬上限，不再 slice(-16)
 *   - M9  无全局 crypto.randomUUID() 残留
 *   - L4/W3 rendezvous 入口用 pathToFileURL
 *   - L9  /federation/model 有字符白名单校验
 *
 * 用法: node test/audit-fixes.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { isHighRisk } from '../host/permission.js'
import { deriveKey, encryptLine, decryptLine } from '../host/crypto.js'
import { safeFileName } from '../host/file-transfer.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')

function main() {
  // S2：版本化能力位也应判高危，堵住 file-v1 绕过门禁。
  for (const cap of ['file', 'file-v1', 'file-v2', 'exec-v1', 'shell-v1', 'command-v3']) {
    assert.equal(isHighRisk(cap), true, `${cap} 应为高危`)
  }
  for (const cap of ['agent', 'agent-v1', 'file-upload', 'File', '', undefined, null, 42]) {
    assert.equal(isHighRisk(cap), false, `${JSON.stringify(cap)} 不应为高危`)
  }

  // M4：配了 sharedSecret 时严格模式拒绝明文帧，密文帧正常解密。
  const key = deriveKey('shared-secret')
  const plain = JSON.stringify({ t: 'hello', from: 'peer-a' })
  const wire = encryptLine(plain, key)
  assert.equal(decryptLine(wire, key, true), plain, '密文帧严格模式应正常解密')
  assert.equal(decryptLine(plain, key, true), null, '明文帧严格模式应被拒绝')
  assert.equal(decryptLine(plain, key, false), plain, '兼容模式明文帧仍放行')

  // M3/W2：Windows 保留设备名（含带扩展名）一律拒绝；普通中文名放行。
  for (const bad of ['CON', 'con', 'NUL', 'AUX.txt', 'COM1', 'com9.log', 'LPT2', 'PRN', 'CON.txt']) {
    assert.equal(safeFileName(bad), '', `保留设备名应被拒绝: ${bad}`)
  }
  assert.equal(safeFileName('报告-2026.txt'), '报告-2026.txt')
  assert.equal(safeFileName('CONSOLE.txt'), 'CONSOLE.txt', '非保留名不应误伤')

  // M1：三源 sha 至少两源一致（源码契约）。
  const dl = read('host/iroh-download.js')
  assert.ok(dl.includes('valid.length < 2'), 'sha 校验应要求至少两源一致')

  // M7：extractAssistantText 从后往前只取最后一条有正文的 assistant 消息。
  const exec = read('host/executor.js')
  assert.ok(/for \(let i = list\.length - 1; i >= 0; i--\)/.test(exec), '应从后往前遍历事件')
  assert.ok(exec.includes('if (text) return text'), '命中最后一条正文应立即返回')

  // M8：via 全链去重 + 硬上限，不再 slice(-16) 截断丢链首。
  const daemon = read('host/daemon.js')
  assert.ok(daemon.includes('MAX_VIA_HOPS'), '应有 via 硬上限常量')
  assert.ok(daemon.includes('[...new Set(rawVia)]'), 'via 应保序去重')
  // 只看非注释代码行（注释里解释了旧版 slice(-16) 的问题，会误伤全文匹配）。
  const codeLines = daemon.split('\n').filter(l => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
  assert.ok(!codeLines.some(l => l.includes('slice(-16)') || l.includes('slice(-16 ')), '不应再截断丢掉链首 origin')

  // M9：无全局 crypto.randomUUID() 残留（统一 import randomUUID）。
  for (const f of ['host/daemon.js', 'host/executor.js', 'index.js']) {
    assert.ok(!/crypto\.randomUUID\(\)/.test(read(f)), `${f} 不应残留全局 crypto.randomUUID()`)
  }

  // L4/W3：rendezvous 入口用 pathToFileURL 而非手写 file:// 拼接。
  const rv = read('host/rendezvous-server.js')
  assert.ok(rv.includes('pathToFileURL'), '入口判断应用 pathToFileURL（Windows 兼容）')

  // L9：/federation/model 有安全字符白名单。
  const idx = read('index.js')
  assert.ok(idx.includes('/^[A-Za-z0-9._:\\/-]+$/'), 'model 名应做字符白名单校验')

  console.log('audit-fixes OK：S2/M4/M3/M1/M7/M8/M9/L4/L9 修复可证伪')
}

main()
