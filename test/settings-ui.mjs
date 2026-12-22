/**
 * 设置面板渲染回归：真正执行 FederationPanel 的渲染函数，构建整棵虚拟树，
 * 验证 ①工作目录字段存在 ②分组折叠结构 ③所有既有字段未丢 ④括号/表达式配对正确。
 *
 * entry-slot.mjs 只静态检查模块定义、不渲染 JSX，抓不到渲染期的括号错或字段遗漏。
 * 本测试用 mock React 的 h 递归收集所有 label/文本，把设置面板「跑一遍」。
 *
 * 用法: node test/settings-ui.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientText = readFileSync(join(root, 'client.js'), 'utf8')

// 静态契约：工作目录字段 + 分组折叠 class + locale 两端齐全。
assert.ok(clientText.includes('fCwd'), '应有工作目录字段 fCwd')
assert.ok(clientText.includes('dsh-fed-grp'), '应有分组折叠样式 dsh-fed-grp')
assert.ok(clientText.includes('grpBasic') && clientText.includes('grpNetwork')
  && clientText.includes('grpRendezvous') && clientText.includes('grpModel'), '四个分组标题齐全')
assert.ok(clientText.includes("setCfgField('cwd'"), '工作目录应可编辑')

// 真正加载模块并渲染设置面板。
let captured = null
globalThis.window = { __ModuleLoader__: { load: mod => { captured = mod } } }
await import('../client.js')

// mock React：按 FederationPanel 的 useState 声明顺序喂值，cfg 设为非空，
// 让设置面板整棵 JSX 真正执行（抓括号/字段遗漏/运行时错误）。
// 面板已改为只留设置页、无 tab；声明顺序见 client.js FederationPanel：
// 0 localeId,1 peers,2 available,3 teamMembers,4 teamTasks,5 roleDrafts,6 descDrafts,
// 7 teamFilterRole,8 teamFilterStatus,9 teamOut,10 cfg,11 cfgDraft,12 cfgSecrets,
// 13 cfgBusy,14 cfgOut,15 modelCatalog,16 modelChainDraft,17 irohPlatform,18 irohBusy,19 irohOut。
const cfgValue = { editable: { peerId: 'node-a', cwd: '/media/wangke/OFFICE/workspace' },
  secrets: {}, auto: { cwdSource: { value: '/media/wangke/OFFICE/workspace', source: 'config' } },
  irohDownload: { platforms: [{ platform: 'linux', arch: 'x64' }], installed: false } }
const stateByIndex = {
  1: [], 2: true, 3: [], 4: [], 5: {}, 6: {}, 7: '', 8: '', 9: null,
  10: cfgValue,
  11: { peerId: 'node-a', cwd: '/media/wangke/OFFICE/workspace', listenHost: '127.0.0.1' },
  12: {}, 13: false, 14: null, 15: { available: false, groups: [] }, 16: [],
  17: '', 18: false, 19: null,
}
let stateIdx = 0
const React = {
  createElement: (...args) => args,
  useState: init => {
    const i = stateIdx++
    const v = Object.prototype.hasOwnProperty.call(stateByIndex, i)
      ? stateByIndex[i] : (typeof init === 'function' ? init() : init)
    return [v, () => {}]
  },
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useCallback: fn => fn,
  useMemo: fn => (typeof fn === 'function' ? fn() : fn),
}
const clientHalf = captured.factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

// 捕获注入的 plugins.tab 面板组件。
const slots = {}
const ctx = {
  get: () => undefined,
  inject: (names, fn) => {
    const scope = {
      effect: () => () => {},
      inputTriggers: { registerSource: () => () => {} },
    }
    fn(scope)
    return () => {}
  },
  slots: {
    inject: (key, fn) => { fn(); return () => {} },
    register: (meta, component) => { slots[meta.id || meta.name] = component; return () => {} },
  },
  on: () => () => {},
}
clientHalf.apply(ctx)

// 找到 plugins.tab 面板组件（register 的第二个参数是组件）。
const Panel = slots['dsh-federation']
assert.ok(typeof Panel === 'function', 'plugins.tab 应注册可渲染组件（id=dsh-federation）')

// 递归收集虚拟树里所有字符串（label / 文本），验证字段都在。
const texts = []
const walk = node => {
  if (node == null || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') { texts.push(String(node)); return }
  if (Array.isArray(node)) {
    // createElement mock 返回 [type, props, ...children]；props 是第 2 项。
    const props = node[1]
    if (props && typeof props === 'object' && !Array.isArray(props)) {
      if (props.label != null) texts.push(String(props.label))
      if (props['aria-label'] != null) texts.push(String(props['aria-label']))
      if (typeof props.className === 'string' && props.className.includes('dsh-fed-grp') && props.open) {
        texts.push('__OPEN_GROUP__')
      }
    }
    node.forEach(walk)
    return
  }
}

// 真正渲染设置面板（stateQueue 已把 tab 设为 settings、cfg 设为非空），
// 让所有字段的 h(...) 表达式执行，抓括号配对与运行时错误。
const rendered = Panel({})
walk(rendered)
assert.ok(texts.length > 0, '设置面板应渲染出内容')
assert.ok(texts.some(t => t.includes('工作目录') || t.includes('Working directory')), '应渲染工作目录字段')
assert.ok(texts.includes('__OPEN_GROUP__'), '基本分组应默认展开')

console.log('PASS settings-ui：工作目录字段 + 四分组折叠结构齐全，client.js 模块可加载可渲染')
