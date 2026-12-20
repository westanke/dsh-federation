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

console.log('PASS 包身份一致性：package.json / cordis.patch.yml / client.js 三者名称一致，files 白名单完整')
