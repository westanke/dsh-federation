/**
 * 联邦入口槽位回归（issue IL4GSG → IL4H07）：
 *   入口必须是 root scope 的插件页 tab（plugins.tab），状态胶囊走输入框工具行左侧的
 *   conversation.input.left（模型选择器 conversation.input.model 之前，极简单字符）。
 *   会话级 conversation.composer.dock 在新会话声明重建时会丢弃 entry，导致「新开会话没有联邦入口」，
 *   所以完整面板入口用 root scope 的 plugins.tab。会话页能力（@派活 + 工具）是 root scope；
 *   输入框内 conversation.input.left 胶囊可点击展开浮层（查看节点/快速派活），会话级槽位
 *   新会话重建最多丢这个快捷入口，@派活与工具不受影响。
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

// 1. 静态契约：旧的胶囊外壳 dsh-fed-card 已移除；新版可点击胶囊浮层 dsh-fed-pop 应存在。
assert.ok(!clientText.includes('dsh-fed-card'), '不应残留旧胶囊外壳 dsh-fed-card')
assert.ok(clientText.includes('dsh-fed-pop'), '会话页可点击胶囊应有浮层 dsh-fed-pop')
assert.ok(clientText.includes('setOpen'), '胶囊浮层应可开合')
assert.ok(clientText.includes('conversation.input.left'), '可点击胶囊仍注入会话输入框左侧')
// 状态胶囊两处：输入框左侧 conversation.input.left（精简版）+ 输入框下方状态条 conversation.composer.dock（原版）。
assert.ok(clientText.includes("inject('conversation.input.left'"), '应注入 conversation.input.left 状态胶囊')
assert.ok(clientText.includes("inject('conversation.composer.dock'"), '应注入 conversation.composer.dock 状态胶囊（下方状态条）')
assert.ok(clientText.includes('dsh-fed-capsule'), '应有状态胶囊外壳 dsh-fed-capsule')
// 输入框内精简版：状态点 + 纯数字（String(peers.length)）；下方状态条原版：状态点 + 「联邦网络 · N 节点」。
assert.ok(clientText.includes("variant === 'bar'"), '应有 variant 区分两处胶囊呈现')
assert.ok(clientText.includes('String(peers.length)'), '输入框内胶囊计数应为纯数字')
assert.ok(clientText.includes('dsh-fed-capsule-bar'), '下方状态条应有原版胶囊样式 dsh-fed-capsule-bar')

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
assert.deepEqual(clientHalf.inject, ['slots'], 'client 只静态声明 baseline 的 slots；inputTriggers 必须动态等待')

// 4. mock ctx，捕获 apply 实际注入的槽位与注册元数据。
const registered = []
const injected = []
const ctx = {
  get: key => {
    if (key === 'locale') return { getSnapshot: () => ({ active: 'zh-CN' }) }
    throw new Error(`unexpected get: ${key}`)
  },
  // 动态 inject：inputTriggers 服务由别的插件提供，mock 里直接回调注入。
  inject: (deps, cb) => {
    if (deps.includes('inputTriggers')) {
      return cb({ inputTriggers: { registerSource: () => () => {} } })
    }
    return cb({})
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

assert.deepEqual(injected, ['plugins.tab', 'conversation.input.left', 'conversation.composer.dock'],
  '应注入 plugins.tab 面板 + 输入框内胶囊 + 下方状态条胶囊')
assert.equal(registered.length, 3, '应注册恰好三个条目：面板 tab + 输入框内胶囊 + 状态条胶囊')
const tab = registered[0]
assert.equal(tab.meta.name, 'plugins.tab')
assert.equal(tab.meta.id, 'dsh-federation', 'tab id 应稳定，便于 owner 按 id 寻址')
assert.equal(tab.meta.order, 8)
assert.equal(typeof tab.meta.label, 'function', 'label 应为 thunk，跟随 locale 投影')
assert.equal(tab.meta.label(), '联邦网络', '中文 locale 下 label 应为「联邦网络」')
assert.equal(typeof tab.component, 'function', '应提供渲染 tab 内容的组件')

const capsule = registered[1]
assert.equal(capsule.meta.name, 'conversation.input.left')
assert.equal(capsule.meta.id, 'dsh-federation-status', '状态胶囊 id 应唯一，不与工具行官方条目冲突')
assert.equal(capsule.meta.order, -8, 'order 为负，排在工具行左侧靠前位置（模型选择器之前）')
assert.equal(capsule.meta.label(), '联邦网络')
assert.equal(typeof capsule.component, 'function', '应提供渲染状态胶囊的组件')

const barCapsule = registered[2]
assert.equal(barCapsule.meta.name, 'conversation.composer.dock')
assert.equal(barCapsule.meta.id, 'dsh-federation-status-bar', '状态条胶囊 id 应唯一')
assert.equal(barCapsule.meta.order, -8)
assert.equal(barCapsule.meta.label(), '联邦网络')
assert.equal(typeof barCapsule.component, 'function', '应提供渲染状态条胶囊的组件')

console.log('PASS 联邦入口槽位：plugins.tab 面板 + 输入框内 conversation.input.left 极简胶囊 + 下方 conversation.composer.dock 原版胶囊，注册元数据与 label thunk 正确')
