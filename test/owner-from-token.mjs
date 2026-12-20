/**
 * Git owner 令牌反查回归（issue IL4H07）：
 *   - 不传 owner 时，从令牌调平台 /user 端点反查 login（param 平台 query、header 平台 Bearer）；
 *   - 反查结果写入 owner/ownerSource，configured 不再依赖手填 owner；
 *   - 反查失败只记状态、不回显令牌；
 *   - 显式 owner 时跳过反查（兼容真实仓库 e2e 与旧配置）。
 * mock fetch，不发真实网络请求。
 */
import assert from 'node:assert/strict'
import { GitRendezvousClient } from '../host/git-rendezvous.js'

const SECRET = 'SUPER-SECRET-TOKEN'
const seen = []

function mockFetch(responder) {
  return async (url, init) => {
    seen.push({ url, init })
    return responder(url, init)
  }
}
const jsonRes = obj => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => obj })

async function main() {
  // 1. Gitee：param 风格，token 放 query，login 反查为 owner。
  seen.length = 0
  const gitee = new GitRendezvousClient({
    platform: 'gitee', token: SECRET, repo: 'federation-RENDEZVOUS',
    fetch: mockFetch(async url => jsonRes({ login: 'westanke' })),
    logger: () => {},
  })
  assert.equal(gitee.configured, true, '有 token+repo 即 configured，不依赖 owner')
  assert.equal(await gitee.ownerResolve, true, '反查应成功')
  assert.equal(gitee.owner, 'westanke', 'owner 应为反查到的 login')
  assert.equal(gitee.ownerSource, 'token', 'ownerSource 应为 token')
  assert.ok(seen.length === 1 && seen[0].url.includes('/user?access_token='), 'param 平台应调 /user?access_token=')
  assert.ok(seen[0].url.includes(SECRET), 'query 里应带 token（这是 Gitee 平台要求）')

  // 2. GitHub：header 风格，token 放 Authorization Bearer。
  seen.length = 0
  const gh = new GitRendezvousClient({
    platform: 'github', token: SECRET, repo: 'federation-RENDEZVOUS',
    fetch: mockFetch(async (url, init) => {
      assert.equal(init.headers.Authorization, `Bearer ${SECRET}`, 'header 平台应带 Bearer')
      return jsonRes({ login: 'westanke-gh' })
    }),
    logger: () => {},
  })
  assert.equal(await gh.ownerResolve, true)
  assert.equal(gh.owner, 'westanke-gh')
  assert.equal(gh.ownerSource, 'token')

  // 3. 反查失败：返回 401，ownerResolve=false，configured 仍为 true（失败只记状态），不抛、不回显 token。
  seen.length = 0
  let logged = ''
  const bad = new GitRendezvousClient({
    platform: 'gitee', token: SECRET, repo: 'federation-RENDEZVOUS',
    fetch: mockFetch(async () => ({
      ok: false, status: 401, headers: { get: () => null },
      json: async () => ({ message: 'bad credentials' }),
    })),
    logger: m => { logged += m },
  })
  assert.equal(await bad.ownerResolve, false, '反查失败应返回 false')
  assert.equal(bad.configured, true, 'configured 只看 token+repo，不看 owner 反查结果')
  assert.ok(!logged.includes(SECRET), '日志不得回显令牌')
  // 关键方法在反查失败时应安全短路，不拼出空 owner 的 URL。
  assert.equal(await bad.announce('peer', 'A', 'ticket'), false)
  assert.deepEqual(await bad.listPeers(), [])

  // 4. 显式 owner：跳过反查，不发网络请求（兼容真实仓库 e2e）。
  seen.length = 0
  const explicit = new GitRendezvousClient({
    platform: 'gitee', owner: 'hand-filled', token: SECRET, repo: 'federation-RENDEZVOUS',
    fetch: mockFetch(async () => { throw new Error('不应发请求') }),
    logger: () => {},
  })
  assert.equal(explicit.owner, 'hand-filled')
  assert.equal(explicit.ownerSource, 'config')
  assert.equal(await explicit.ownerResolve, true)
  assert.equal(seen.length, 0, '显式 owner 时不应发反查请求')

  console.log('PASS Git owner 令牌反查：Gitee param / GitHub Bearer / 失败短路不回显 / 显式 owner 跳过')
}

main().catch(err => { console.error(err); process.exit(1) })
