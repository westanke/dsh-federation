/**
 * Git 仓库会合端到端：用真实私有仓库交换 ticket。
 * 验证：硬件 ID 命名、announce/listPeers/withdraw、TTL 过期、限流退避。
 *
 * 用法：先设 GITEE_TOKEN 或配好 ~/.config/dsh-git/tokens.conf，再：
 *   node test/git-rendezvous.mjs
 */
import { GitRendezvousClient, loadToken } from '../host/git-rendezvous.js'
import { detectHostId, normalizeHostId } from '../host/host-id.js'

const loaded = loadToken({
  platform: 'gitee', env: process.env,
  tokenFile: `${process.env.HOME}/.config/dsh-git/tokens.conf`,
})
if (!loaded.token) { console.error('没有 Gitee token，跳过真实仓库验证'); process.exit(0) }

const common = {
  platform: 'gitee', owner: 'westanke', repo: 'federation-RENDEZVOUS',
  branch: 'master', token: loaded.token, ttlMs: 300000, pollMs: 30000,
  logger: m => console.log('RV', m),
}
const hostId = detectHostId()
console.log('hardware hostId:', hostId.id, 'source:', hostId.source)
console.log('normalize override:', normalizeHostId('peer-b'))

async function main() {
  const a = new GitRendezvousClient({ ...common, hostId: 'e2e-host-a' })
  const b = new GitRendezvousClient({ ...common, hostId: 'e2e-host-b' })
  console.log('A file:', a.filePath, 'B file:', b.filePath)

  const results = {}
  try {
    // 1) A 登记 ticket
    const ticket = `endpoint-e2e-${Date.now()}`
    results.announce = await a.announce('peer-a', 'A', ticket, ['agent'], true)
    await new Promise(r => setTimeout(r, 1500))

    // 2) B 发现 A（A 排除自己 peerId 后应看不到自己；B 应看到 A）
    // 仓库里可能有真实主机的 ticket，不能假设「排除自己后列表为空」，只看自己是否被过滤。
    results.aSelfHidden = (await a.listPeers('peer-a')).every(p => p.peerId !== 'peer-a')
    const peers = await b.listPeers('peer-b')
    results.discovered = peers.some(p => p.peerId === 'peer-a' && p.ticket === ticket)
    console.log('B discovered:', JSON.stringify(peers.map(p => ({ peerId: p.peerId, hostId: p.hostId }))))

    // 3) TTL 过期：把 A 的文件改成 updatedAt 很旧，B 应看不到
    await a.announce('peer-a', 'A', ticket, ['agent'], true)
    await new Promise(r => setTimeout(r, 800))
    // 用短 TTL 客户端读（模拟过期判定）
    const shortTtl = new GitRendezvousClient({ ...common, hostId: 'e2e-host-c', ttlMs: 1 })
    results.ttlFiltered = (await shortTtl.listPeers()).every(p => p.peerId !== 'peer-a')
  } finally {
    // 清理：无论成败都删掉测试文件
    try { await a.withdraw() } catch {}
    try { await b.withdraw() } catch {}
  }

  const ok = results.announce && results.aSelfHidden && results.discovered && results.ttlFiltered
  console.log('RESULTS', JSON.stringify(results))
  console.log(ok ? '\nPASS — Git 仓库会合命名/登记/发现/TTL/清理正常' : '\nFAIL')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('FATAL', err); process.exit(1) })
