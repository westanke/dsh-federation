/**
 * 联邦入口槽位回归（issue IL4GSG → IL4H07）：
 *   入口必须是 root scope 的插件页 tab（plugins.tab），状态胶囊走 root scope 的 shell.overlay。
 *   会话级 conversation.composer.dock 在新会话声明重建时会丢弃 entry，导致「新开会话没有联邦入口」，
 *   所以两个入口都不用会话级槽位；plugins.tab 与 shell.overlay 都是 root scope，不受会话切换影响。
 *
 * 这里真正加载 client.js 的 ModuleLoader 模块定义，调用 factory + apply，
 * 断言注入目标、注册元数据与 label thunk，而不是只做字符串匹配。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientText = readFileSync(join(root, 'client.js'), 'utf8')

// 1. 静态契约：旧的会话级胶囊外壳 / popover / 开关已移除，且不再注入会话级 dock。
assert.ok(!clientText.includes('dsh-fed-card'), '不应残留旧胶囊外壳 dsh-fed-card')
assert.ok(!clientText.includes('dsh-fed-pop'), '不应残留 popover dsh-fed-pop')
assert.ok(!clientText.includes("inject('conversation.composer.dock'"), '不应注入会话级 composer.dock')
assert.ok(!clientText.includes('setOpen'), '不应残留 popover 开关状态')
// 新状态胶囊：root scope shell.overlay，外壳 dsh-fed-capsule。
assert.ok(clientText.includes("inject('shell.overlay'"), '应注入 root scope 的 shell.overlay 状态胶囊')
assert.ok(clientText.includes('dsh-fed-capsule'), '应有状态胶囊外壳 dsh-fed-capsule')

// 2. 真正加载 client.js 的模块定义（mock window.__ModuleLoader__）。
let captured = null
globalThis.window = {
  __ModuleLoader__: { load: mod => { captured = mod } },
}
await import('../client.js')
assert.ok(captured, 'client.js 应通过 __ModuleLoader__.load 注册模块')
assert.equal(captured.id, 'dsh-federation')

// 3. mock React（factory 只解构、不渲染，给空函数即可）。
const React = {
  createElement: (...args) => args,
  useState: () => [null, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useCallback: fn => fn,
}
const clientHalf = captured.factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})
assert.deepEqual(clientHalf.inject, ['slots'], 'client 应声明 slots 注入')

// 4. mock ctx，捕获 apply 实际注入的槽位与注册元数据。
const registered = []
const injected = []
const ctx = {
  get: key => {
    assert.equal(key, 'locale')
    return { getSnapshot: () => ({ active: 'zh-CN' }) }
  },
  slots: {
    inject: (slotName, cb) => {
      injected.push(slotName)
      return cb()
    },
    register: (meta, component) => {
      registered.push({ meta, component })
      return () => {}
    },
  },
}
clientHalf.apply(ctx)

assert.deepEqual(injected, ['plugins.tab', 'shell.overlay'],
  '应同时注入 plugins.tab 完整面板与 shell.overlay 状态胶囊（均 root scope）')
assert.equal(registered.length, 2, '应注册恰好两个条目：面板 tab + 状态胶囊')
const tab = registered[0]
assert.equal(tab.meta.name, 'plugins.tab')
assert.equal(tab.meta.id, 'dsh-federation', 'tab id 应稳定，便于 owner 按 id 寻址')
assert.equal(tab.meta.order, 8)
assert.equal(typeof tab.meta.label, 'function', 'label 应为 thunk，跟随 locale 投影')
assert.equal(tab.meta.label(), '联邦网络', '中文 locale 下 label 应为「联邦网络」')
assert.equal(typeof tab.component, 'function', '应提供渲染 tab 内容的组件')

const capsule = registered[1]
assert.equal(capsule.meta.name, 'shell.overlay')
assert.equal(capsule.meta.id, 'dsh-federation-status', '状态胶囊 id 应唯一，不与浮层官方条目冲突')
assert.equal(capsule.meta.order, 8)
assert.equal(capsule.meta.label(), '联邦网络')
assert.equal(typeof capsule.component, 'function', '应提供渲染状态胶囊的组件')

console.log('PASS 联邦入口槽位：root scope plugins.tab 完整面板 + shell.overlay 状态胶囊，注册元数据与 label thunk 正确')
