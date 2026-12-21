/**
 * 包身份一致性回归（issue IL4G9X）：
 *   npm 包名 / cordis.patch.yml 的 insert.name / client.js 的 ModuleLoader id 必须一致，
 *   否则 Loader 按错误 specifier import 包，entry 只报 warning 不激活。
 * 同时守住 files 白名单：cli.mjs 与中英 README 漏列会导致装包后功能缺失。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')

const pkg = JSON.parse(read('package.json'))
const patch = read('cordis.patch.yml')
const client = read('client.js')

const patchName = patch.match(/^\s*- id:[\s\S]*?^\s*name:\s*'([^']+)'/m)?.[1]
const clientId = client.match(/window\.__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/)?.[1]

assert.equal(pkg.private, false, '包必须可发布（private=false）')
assert.match(pkg.version, /^\d+\.\d+\.\d+$/, '版本必须是语义化版本')
assert.ok(patchName, 'cordis.patch.yml 应含 insert 行的 name')
assert.equal(patchName, pkg.name, 'patch insert.name 必须等于 package.json name')
assert.ok(clientId, 'client.js 应含 ModuleLoader id')
assert.equal(clientId, pkg.name, 'Client 模块 id 必须等于 package.json name')

for (const [label, text] of [['cordis.patch.yml', patch], ['client.js', client]]) {
  assert.ok(!text.includes('@local/dsh-federation'), `${label} 不应残留 @local 包名`)
}

for (const file of ['cli.mjs', 'README_EN.md', 'CHANGELOG.md', 'AGENTS.md']) {
  assert.ok(pkg.files.includes(file), `package.json files 必须包含 ${file}`)
}
assert.ok(pkg.files.includes('host/*.js'), 'package.json files 必须包含 host/*.js')
assert.ok(read('README.md').length > 0, 'README.md 必须存在（npm 默认包含，无需列在 files）')

// 双语技术文档口径一致性（借鉴 dsh-remote-bridge docs:check 的可行部分）：
// 关键口径（engines.dsh 版本范围）必须在 TECHNICAL 中英双语同时出现，避免 §6「README 双站/双语漂移」。
const engineRange = pkg.engines?.dsh
assert.ok(engineRange, 'package.json 应声明 engines.dsh')
for (const [label, file] of [['TECHNICAL.md', 'docs/TECHNICAL.md'], ['TECHNICAL.en.md', 'docs/TECHNICAL.en.md']]) {
  const text = read(file)
  // 版本范围里的关键端点（如 0.3.0-rc.1 / 0.4.0）至少在一份 README 出现；双语都提才不漂移。
  const endpoints = engineRange.match(/\d+\.\d+\.\d+(?:-rc\.\d+)?/g) ?? []
  assert.ok(endpoints.length > 0, `${label} 校验需要 engines.dsh 含版本数字`)
  for (const ep of endpoints) {
    // 端点可能写作 0.3.0-rc.1 或拆成 0.3.0 + rc.1，按主版本数字断言以免误红。
    const majorMinor = ep.split('-')[0]
    assert.ok(text.includes(majorMinor), `${label} 应含 engines.dsh 版本端点 ${majorMinor}（双语口径一致）`)
  }
}

console.log('PASS 包身份一致性：package.json / cordis.patch.yml / client.js 名称一致，files 白名单完整，TECHNICAL 双语口径一致')
