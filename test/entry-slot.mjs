/**
 * 联邦入口槽位回归（issue IL4GSG，「换个入口形式」）：
 *   入口必须从会话级 conversation.composer.dock 胶囊，换成 root scope 的插件页 tab（plugins.tab）。
 *   会话级槽位在新会话声明重建时会丢弃 entry，导致「新开会话没有联邦入口」；
 *   plugins.tab 是 root scope，应用生命周期内只声明一次，不受会话切换影响。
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

// 1. 静态契约：胶囊外壳与 popover 已彻底移除，不再有会话级注入。
assert.ok(!clientText.includes('dsh-fed-card'), '不应残留胶囊外壳 dsh-fed-card')
assert.ok(!clientText.includes('dsh-fed-pop'), '不应残留 popover dsh-fed-pop')
assert.ok(!clientText.includes("inject('conversation.composer.dock'"), '不应再注入会话级 composer.dock')
assert.ok(!clientText.includes('setOpen'), '不应残留 popover 开关状态')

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

assert.deepEqual(injected, ['plugins.tab'], '入口应注入 plugins.tab（root scope），不再是会话级槽位')
assert.equal(registered.length, 1, '应注册恰好一个 tab 条目')
const { meta, component } = registered[0]
assert.equal(meta.name, 'plugins.tab')
assert.equal(meta.id, 'dsh-federation', 'tab id 应稳定，便于 owner 按 id 寻址')
assert.equal(meta.order, 8)
assert.equal(typeof meta.label, 'function', 'label 应为 thunk，跟随 locale 投影')
assert.equal(meta.label(), '联邦网络', '中文 locale 下 label 应为「联邦网络」')
assert.equal(typeof component, 'function', '应提供渲染 tab 内容的组件')

console.log('PASS 联邦入口槽位：从会话级胶囊改为 root scope 插件页 tab，注册元数据与 label thunk 正确')
