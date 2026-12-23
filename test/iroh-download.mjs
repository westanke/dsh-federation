/**
 * iroh 二进制多源竞速下载：平台映射 / sha256 交叉校验 / 竞速择优 / 安全落盘。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile, unlink, rmdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  assetForPlatform, supportedPlatforms, parseSha256, binaryPathForPlatform,
  defaultDownloadDir, downloadIrohBinary,
} from '../host/iroh-download.js'
import { resolveIrohBinary } from '../host/iroh-tunnel.js'

const ASSET = assetForPlatform(process.platform, process.arch)?.asset || 'iroh-serve-0.1.0-linux-amd64'
const HASH = createHash('sha256').update('fake-binary-content').digest('hex')
const HOSTS = ['atomgit.com', 'gitee.com', 'github.com']

/** 构造可控的 fetch 替身：按 host 给 sha256 文本 / 二进制 / 延迟。 */
function fakeFetch({ sha = {}, buf = {}, delay = {}, badLength = {} } = {}) {
  return async url => {
    const host = new URL(url).hostname
    await new Promise(r => setTimeout(r, delay[host] ?? 0))
    const isSha = url.endsWith('.sha256')
    const value = isSha ? sha[host] : buf[host]
    if (value === undefined) return { ok: false, status: 404 }
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value))
    return {
      ok: true,
      headers: { get: () => badLength[host] ?? String(bytes.length) },
      text: async () => bytes.toString('utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    }
  }
}

const shaLine = hash => `${hash}  ${ASSET}\n`
const goodSha = Object.fromEntries(HOSTS.map(h => [h, shaLine(HASH)]))
const goodBuf = Object.fromEntries(HOSTS.map(h => [h, Buffer.from('fake-binary-content')]))

async function main() {
  // 1) 平台映射与资产表
  assert.equal(supportedPlatforms().length, 5, '应有 5 个平台资产')
  for (const [platform, arch] of [
    ['win32', 'x64'], ['darwin', 'x64'], ['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64'],
  ]) {
    assert.ok(assetForPlatform(platform, arch), `${platform}-${arch} 应受支持`)
  }
  assert.equal(assetForPlatform('linux', 'mips'), null, '不支持的平台应返回 null')
  assert.equal(assetForPlatform('', 'x64'), null, '空平台应返回 null')
  const info = assetForPlatform('linux', 'x64')
  assert.equal(info.urls.length, 3, '应有三个镜像源')
  assert.deepEqual(info.urls.map(u => new URL(u.url).hostname), HOSTS)

  // 2) sha256 解析
  assert.equal(parseSha256(shaLine(HASH), ASSET), HASH)
  assert.equal(parseSha256(`${HASH}  other-file\n`, ASSET), '', '文件名不匹配应拒绝')
  assert.equal(parseSha256('garbage', ASSET), '')

  // 3) 三源竞速：AtomGit 最快 → 胜出，落盘且内容正确
  const dir = path.resolve('var/iroh-test-download')
  await mkdir(dir, { recursive: true })
  try {
    const result = await downloadIrohBinary({
      platform: 'linux', arch: 'x64', dir,
      fetchImpl: fakeFetch({
        sha: goodSha, buf: goodBuf,
        delay: { 'atomgit.com': 5, 'gitee.com': 30, 'github.com': 60 },
      }),
    })
    assert.equal(result.ok, true, '竞速下载应成功')
    assert.equal(result.source, 'atomgit', '最快源应胜出')
    assert.equal(result.sha256, HASH)
    assert.equal(result.size, Buffer.byteLength('fake-binary-content'))
    assert.equal(path.basename(result.path), ASSET)
    assert.equal((await readFile(result.path)).toString(), 'fake-binary-content', '落盘内容应一致')
    assert.equal(binaryPathForPlatform(dir, 'linux', 'x64'), result.path)
  } finally {
    await unlink(path.join(dir, ASSET)).catch(() => {})
    await rmdir(dir).catch(() => {})
  }

  // 4) 三源 sha256 不一致 → 拒绝（防单源投毒）
  const poisoned = await downloadIrohBinary({
    platform: 'linux', arch: 'x64', dir,
    fetchImpl: fakeFetch({
      sha: { ...goodSha, 'gitee.com': shaLine('f'.repeat(64)) },
      buf: goodBuf,
    }),
  })
  assert.deepEqual(poisoned, { ok: false, code: 'checksum-mismatch' })

  // 5) 某源 sha256 不可达但其余一致 → 仍可下载
  const partial = await mkdir(dir, { recursive: true }).then(() => downloadIrohBinary({
    platform: 'linux', arch: 'x64', dir,
    fetchImpl: fakeFetch({
      sha: { 'atomgit.com': shaLine(HASH), 'gitee.com': shaLine(HASH) }, buf: goodBuf,
    }),
  }))
  assert.equal(partial.ok, true, '部分源不可达应降级成功')
  await unlink(path.join(dir, ASSET)).catch(() => {})

  // 6) 二进制内容校验失败 → 全源失败，不落盘
  const bad = await downloadIrohBinary({
    platform: 'linux', arch: 'x64', dir,
    fetchImpl: fakeFetch({
      sha: goodSha,
      buf: Object.fromEntries(HOSTS.map(h => [h, Buffer.from('tampered')])),
    }),
  })
  assert.deepEqual(bad, { ok: false, code: 'download-failed' })
  assert.equal(existsSync(path.join(dir, ASSET)), false, '校验失败不得落盘')

  // 7) 体积超限 → payload-too-large
  const huge = await downloadIrohBinary({
    platform: 'linux', arch: 'x64', dir,
    fetchImpl: fakeFetch({
      sha: goodSha, buf: goodBuf,
      badLength: Object.fromEntries(HOSTS.map(h => [h, '999999999999'])),
    }),
  })
  assert.deepEqual(huge, { ok: false, code: 'download-failed' })
  await rmdir(dir).catch(() => {})

  // 8) resolveIrohBinary 自动探测下载目录（不覆盖用户已有文件）
  const bin = binaryPathForPlatform(defaultDownloadDir(), 'linux', 'x64')
  const had = existsSync(bin)
  const savedBinEnv = process.env.IROH_SERVE_BIN
  delete process.env.IROH_SERVE_BIN
  if (!had) {
    try {
      await mkdir(path.dirname(bin), { recursive: true })
      await writeFile(bin, 'fake')
      assert.equal(resolveIrohBinary(''), bin, '应探测到已下载的二进制')
      assert.equal(resolveIrohBinary(bin), path.resolve(bin), '显式配置优先并规范化路径')
      assert.equal(resolveIrohBinary('/definitely/not/existing/iroh-serve'), bin, '显式不存在路径应降级自动探测')
      assert.equal(resolveIrohBinary('bad\npath'), bin, '含控制字符路径应降级自动探测')
    } finally {
      await unlink(bin).catch(() => {})
    }
  }
  if (savedBinEnv !== undefined) process.env.IROH_SERVE_BIN = savedBinEnv

  // 9) R8：跨源重定向应被拒
  const evilFetch = async () => ({ ok: true, status: 302, headers: { get: k => k === 'location' ? 'https://evil.example/x' : null } })
  const evil = await downloadIrohBinary({ platform: 'linux', arch: 'x64', dir, fetchImpl: evilFetch })
  assert.equal(evil.ok, false, '跨源重定向应被拒')

  console.log('iroh-download OK：平台映射 / sha256 交叉校验 / 三源竞速 / 安全落盘 / 自动探测')
}

main().catch(err => { console.error(err); process.exit(1) })
