/**
 * 面板「只留设置」+ 会话页能力回归（2026-12-22 用户定：人类都在会话里派活，页面除设置外不再操作）。
 *
 * client.js：
 *   - 面板不再有 tab 栏与派活/房间/文件分区，只渲染设置内容；
 *   - @成员派活回执拼 startedAtText/endedAtText/durationMs（「开始于/完成于/耗时」）；
 *   - 会话页胶囊可点击展开浮层：列在线节点 + 快速派活（带绝对时间回执）。
 * index.js：
 *   - federation_room / federation_file 工具注册，走帧不走 REST；
 *   - 文件工具复用外层 isFileSendAllowed 路径白名单。
 *
 * 用法: node test/panel-ux.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientText = readFileSync(join(root, 'client.js'), 'utf8')
const indexText = readFileSync(join(root, 'index.js'), 'utf8')

// --- client.js 静态契约 ---
// 面板不再铺开 tab：无 tab 状态/栏，无派活/房间/文件分区 JSX。
assert.ok(!clientText.includes("useState('invoke')"), '面板不应再有 invoke tab 状态')
assert.ok(!clientText.includes('dsh-fed-tabs'), '面板不应再有 tab 栏')
assert.ok(!clientText.includes('tab === '), '面板不应再有 tab 条件渲染')
assert.ok(!clientText.includes('tabInvoke'), '面板不应再渲染派活 tab 文案')
assert.ok(!clientText.includes('tabRoom'), '面板不应再渲染房间 tab 文案')
assert.ok(!clientText.includes('tabFile'), '面板不应再渲染文件 tab 文案')
// 会话页能力仍在。
assert.ok(clientText.includes('receiptLine(data, t)'), '@派活回执应拼绝对时间')
assert.ok(clientText.includes('startedAtText'), 'done 事件解析应保留 startedAtText')
assert.ok(clientText.includes('dsh-fed-pop'), '可点击胶囊应有浮层')
assert.ok(clientText.includes('quickDispatch'), '胶囊浮层应有快速派活')
assert.ok(clientText.includes('capsuleOpen'), '胶囊应有可点击提示文案')
assert.ok(clientText.includes('const open = true') === false, '面板不应再引用 open 死变量')
// 会话页胶囊浮层改版：CSS 自注入（不依赖设置页）+ 模态弹窗 + 关闭入口 + 能力小标签。
const capsuleSrc = clientText.slice(clientText.indexOf('function makeCapsule('), clientText.indexOf('function makeMentionSource('))
assert.ok(capsuleSrc.includes("h('style', null, css())"), '会话页胶囊必须自带 CSS，未打开设置页也要有样式')
assert.ok(capsuleSrc.includes('dsh-fed-pop-mask') && capsuleSrc.includes('dsh-fed-pop-card'), '浮层应为遮罩模态弹窗')
assert.ok(capsuleSrc.includes("e.key === 'Escape'"), '弹窗应支持 ESC 关闭')
// 设置页重设：分类徽章 / 联机规则清单 / 概览卡 / 窄屏单列。
assert.ok(clientText.includes('@media (max-width:420px)'), '设置页应有窄屏单列适配')
assert.ok(clientText.includes('settingsRulesTitle'), '联机规则折叠头应只放短标题')
assert.ok(clientText.includes('badgeUnique') && clientText.includes('badgeSecret'), '双语应有四类徽章')

// --- index.js 静态契约：房间/文件工具走帧不走 REST ---
assert.ok(indexText.includes("name: 'federation_room'"), '应注册 federation_room 工具')
assert.ok(indexText.includes("name: 'federation_file'"), '应注册 federation_file 工具')
assert.ok(indexText.includes('daemon.roomSend('), '房间工具应走 daemon.roomSend 帧')
assert.ok(indexText.includes('fileTransfer.send('), '文件工具应走 fileTransfer 帧')
// 文件工具复用外层白名单：REST 与工具都用 isFileSendAllowed，且只定义一次。
assert.equal((indexText.match(/const isFileSendAllowed/g) || []).length, 1, '路径白名单应只定义一次，供 REST 与工具共用')
assert.ok(indexText.includes('if (!isFileSendAllowed(p)) return { ok: false, code: \'invalid-params\' }'),
  '文件工具应拒绝白名单外路径且不回显路径')
assert.ok(indexText.includes('content.length > fileTransfer.maxFileBytes'), '文件工具应守住体积上限')
assert.ok(indexText.includes("code: 'payload-too-large'"), '文件工具超限应回固定码')
assert.ok(indexText.includes('path.basename(p)'), '文件工具发送应用 basename 做文件名安全')
assert.ok(indexText.includes('daemon.subscribeRoom(pushRoom)'), '房间工具 list 的数据源应来自 daemon 房间订阅')

// --- 真正渲染 FederationPanel（只设置页）---
let captured = null
globalThis.window = { __ModuleLoader__: { load: mod => { captured = mod } } }
await import('../client.js')

// FederationPanel useState 顺序（智能团队可视化 + 只留设置）：
// 0 localeId 1 peers 2 available 3 teamMembers 4 teamTasks 5 roleDrafts 6 descDrafts
// 7 teamFilterRole 8 teamFilterStatus 9 teamOut 10 cfg 11 cfgDraft 12 cfgSecrets
// 13 cfgBusy 14 cfgOut 15 modelCatalog 16 modelChainDraft 17 irohPlatform 18 irohBusy 19 irohOut
const peers = [
  { id: 'peer-a', name: '节点A', capabilities: ['agent-v1', 'file-v1', 'status-v9'], online: true },
]
const teamMembers = [
  { id: 'peer-a', name: '节点A', role: 'build', description: '构建机', online: true, capabilities: ['agent-v1'] },
]
const teamTasks = [
  { callId: 'call-1', peer: 'peer-a', role: 'build', status: 'ok', text: '完成构建', startedAt: '2026-12-22 13:00:00' },
]
const cfgValue = { editable: { peerId: 'node-a' }, secrets: {}, auto: {}, irohDownload: { platforms: [], installed: true } }
const panelState = {
  1: peers, 2: true, 3: teamMembers, 4: teamTasks, 5: { 'peer-a': 'build' },
  6: { 'peer-a': '构建机' }, 7: '', 8: '', 9: null,
  10: cfgValue, 11: { peerId: 'node-a' }, 12: {}, 13: false, 14: null,
  15: { available: false, groups: [] }, 16: [], 17: '', 18: false, 19: null,
}

function makeReact(state) {
  let idx = 0
  return {
    createElement: (...args) => args,
    useState: init => {
      const i = idx++
      const v = Object.prototype.hasOwnProperty.call(state, i)
        ? state[i] : (typeof init === 'function' ? init() : init)
      return [v, () => {}]
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useCallback: fn => fn,
    useMemo: fn => (typeof fn === 'function' ? fn() : fn),
  }
}

function loadPanel(React) {
  let panel
  const ctx = {
    get: () => undefined,
    inject: (names, fn) => { fn({ effect: () => () => {}, inputTriggers: { registerSource: () => () => {} } }); return () => {} },
    slots: {
      inject: (key, fn) => { fn(); return () => {} },
      register: (meta, comp) => {
        if (meta.id === 'dsh-federation') panel = comp
        if (meta.id === 'dsh-federation-status') panel.capsule = comp
        return () => {}
      },
    },
    on: () => () => {},
  }
  captured.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  }).apply(ctx)
  return panel
}

function collect(node, out) {
  if (node == null || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') { out.texts.push(String(node)); return }
  if (Array.isArray(node)) {
    // 纯子节点数组（如 members.map(...)）：逐项收集，不当作 React 元素解析 props。
    if (Array.isArray(node[0])) { for (const child of node) collect(child, out); return }
    if (typeof node[0] === 'string') out.tags.push(node[0])
    const props = node[1]
    if (props && typeof props === 'object' && !Array.isArray(props)) {
      if (props['aria-label'] != null) out.texts.push(String(props['aria-label']))
      if (props.placeholder != null) out.texts.push(String(props.placeholder))
      if (typeof props.className === 'string') out.classes.push(props.className)
      if (props['data-kind'] != null) out.kinds.push(String(props['data-kind']))
    }
    for (const child of node.slice(2)) collect(child, out)
  }
  return out
}

{
  const panel = loadPanel(makeReact(panelState))
  const o = collect(panel({}), { texts: [], tags: [], classes: [], kinds: [] })
  assert.ok(o.texts.some(t => t.includes('工作目录') || t.includes('Working directory')), '设置页应渲染工作目录字段')
  assert.ok(o.texts.includes('保存') || o.texts.includes('Save'), '设置页应渲染保存按钮')
  // 面板里不应出现派活/房间/文件的旧文案（tab 已删）。
  assert.ok(!o.texts.includes('派活'), '面板不应渲染派活分区')
  assert.ok(!o.texts.includes('房间'), '面板不应渲染房间分区')
  // 设置页重设结构确实渲染出来（不是只写进 CSS）。
  assert.ok(o.classes.includes('dsh-fed-hero'), '应渲染顶部概览卡')
  assert.ok(o.classes.includes('dsh-fed-savebar'), '应渲染独立保存栏')
  assert.ok(o.classes.includes('dsh-fed-badge') && o.classes.includes('dsh-fed-rule'), '应渲染分类徽章与联机规则清单')
  assert.ok(o.classes.includes('dsh-fed-arow'), '自动获取区应键值对齐')
  assert.ok(o.classes.includes('dsh-fed-team') && o.classes.includes('dsh-fed-team-card'), '应渲染智能团队可视化成员卡')
  assert.ok(o.classes.includes('dsh-fed-team-task') && o.texts.some(t => t.includes('完成构建')), '应渲染任务板')
  for (const k of ['unique', 'match', 'local', 'secret']) {
    assert.ok(o.kinds.includes(k), `应渲染 ${k} 分类徽章`)
  }
}

// 真正渲染会话页胶囊（open=true）：必须自带 <style>，且弹窗结构完整。
{
  const capsuleState = {
    1: peers, 2: teamTasks, 3: true, 4: true, 5: 'peer-a', 6: '', 7: false, 8: null,
  }
  const panel = loadPanel(makeReact(capsuleState))
  const capsule = panel.capsule
  assert.equal(typeof capsule, 'function', '应注册会话页可点击胶囊组件')
  const o = collect(capsule({}), { texts: [], tags: [], classes: [], kinds: [] })
  assert.ok(o.tags.includes('style'), '会话页胶囊必须自带 <style>，不依赖设置页注入 CSS')
  assert.ok(o.classes.includes('dsh-fed-pop-mask') && o.classes.includes('dsh-fed-pop-card'), '应渲染遮罩模态弹窗')
  assert.ok(o.classes.includes('dsh-fed-pop-close') && o.classes.includes('dsh-fed-pop-cap'), '应渲染关闭按钮与能力小标签')
  assert.ok(!o.classes.includes('dsh-fed-pop-h'), '不应残留旧的裸文本浮层头')
}

console.log('PASS panel-ux：面板只留设置页 + @回执时间 + 胶囊浮层 + 房间/文件工具 全部可证伪')
