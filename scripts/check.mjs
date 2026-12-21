#!/usr/bin/env node
/**
 * 轻量单元校验：直接 import 构建产物，断言纯函数行为。
 *
 * 本脚本只用 node 自身 import，作为 vitest 之外的轻量行为校验。
 *
 * 它和 smoke.mjs 的分工：
 *   smoke.mjs  —— 校验「形状」：manifest、具名导出、client 包装、apply 不抛异常
 *   本脚本      —— 校验「行为」：多连接解析、老配置回退、活引用、默认连接
 *
 *   node scripts/check.mjs
 */
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const manifest = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))
const mod = await import(pathToFileURL(join(pluginDir, manifest.main ?? 'lib/index.js')).href)

let failures = 0

/**
 * 断言两个值相等。
 * @param label - 用例描述。
 * @param actual - 实际值。
 * @param expected - 期望值。
 */
function expectEqual(label, actual, expected) {
  if (Object.is(actual, expected)) {
    console.log(`  \u2713 ${label}`)
  } else {
    failures += 1
    console.log(`  \u2717 ${label}\n      期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}

/**
 * 断言函数抛错，且消息包含片段。
 * @param label - 用例描述。
 * @param fn - 被测函数。
 * @param fragment - 期望的错误片段。
 */
function expectThrows(label, fn, fragment) {
  try {
    fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    expectEqual(`${label}（错误含“${fragment}”）`, message.includes(fragment), true)
    return
  }
  failures += 1
  console.log(`  \u2717 ${label}\n      期望抛错，实际没有`)
}

console.log(`\n行为校验 ${manifest.name}\n`)

// --- 1. 老配置回退 ---------------------------------------------------------
console.log('legacy fallback')

const empty = mod.resolveConnections(undefined)
expectEqual('无配置也能解析出一条连接', empty.connections.length, 1)
expectEqual('回退连接 id 是 default', empty.connections[0].id, 'default')
expectEqual('回退主机 127.0.0.1', empty.connections[0].host, '127.0.0.1')
expectEqual('回退端口 3306', empty.connections[0].port, 3306)
expectEqual('回退用户 root', empty.connections[0].user, 'root')
expectEqual('回退默认 id = default', empty.defaultId, 'default')

const legacy = mod.resolveConnections({ host: '192.0.2.9', port: 3307, user: 'dsh', password: 'x', database: 'app' })
expectEqual('老字段 host 生效', legacy.connections[0].host, '192.0.2.9')
expectEqual('老字段 port 生效', legacy.connections[0].port, 3307)
expectEqual('老字段 database 生效', legacy.connections[0].database, 'app')

const envLegacy = mod.resolveConnections({ host: 'db' }, { DSH_MYSQL_QUERY_PASSWORD: 'from-env' })
expectEqual('环境变量密码优先', envLegacy.connections[0].password, 'from-env')

// --- 2. 多连接 -------------------------------------------------------------
console.log('\nmulti connection')

const multi = mod.resolveConnections({
  connections: [
    { id: 'prod', name: '生产', host: '192.0.2.1', port: 3306, user: 'ro', ssh: { enabled: true, host: 'jump', user: 'ops', password: 'p' } },
    { id: 'test', host: '192.0.2.2', user: 'ro', passwordEnv: 'TEST_PW', maxRows: 50, queryTimeoutMs: 5000 },
  ],
  defaultConnection: 'test',
  maxRows: 1000,
  queryTimeoutMs: 30000,
}, { TEST_PW: 'pw-from-env' })
expectEqual('解析出两条连接', multi.connections.length, 2)
expectEqual('默认连接取 defaultConnection', multi.defaultId, 'test')
expectEqual('连接级 maxRows 覆盖全局', multi.connections[1].maxRows, 50)
expectEqual('连接级 timeout 覆盖全局', multi.connections[1].queryTimeoutMs, 5000)
expectEqual('未覆盖的 maxRows 继承全局', multi.connections[0].maxRows, 1000)
expectEqual('SSH enabled 解析', multi.connections[0].ssh.enabled, true)
expectEqual('SSH 默认端口 22', multi.connections[0].ssh.port, 22)
expectEqual('passwordEnv 解析', multi.connections[1].password, 'pw-from-env')

const viaPick = mod.pickConnection(multi, 'prod')
expectEqual('pickConnection 按 id 选', viaPick.id, 'prod')
expectEqual('pickConnection 省略用默认', mod.pickConnection(multi).id, 'test')
expectThrows('未知连接报错并列出可用 id', () => mod.pickConnection(multi, 'nope'), 'prod')

const writeBundle = mod.resolveConnections({
  allowWrite: true,
  connections: [
    { id: 'dev', host: 'db', writable: true, allowUnsafe: true },
    { id: 'prod', host: 'db', writable: false },
  ],
}, {})
expectEqual('全局 allowWrite 解析', writeBundle.allowWrite, true)
expectEqual('连接 writable 解析', writeBundle.connections[0].writable, true)
expectEqual('连接 allowUnsafe 解析', writeBundle.connections[0].allowUnsafe, true)
expectEqual('未标记的连接默认不可写', writeBundle.connections[1].writable, false)

// --- 2.5 写 SQL 校验 -------------------------------------------------------
console.log('\nwrite policy')

expectEqual('普通 UPDATE 放行', mod.validateWrite('UPDATE t SET a=1 WHERE id=1').ok, true)
expectEqual('普通 UPDATE 不标高危', mod.validateWrite('UPDATE t SET a=1 WHERE id=1').destructive, false)
expectEqual('无 WHERE UPDATE 默认拒绝', mod.validateWrite('UPDATE t SET a=1').ok, false)
expectEqual('allowUnsafe 后无 WHERE 放行', mod.validateWrite('UPDATE t SET a=1', { allowUnsafe: true }).ok, true)
expectEqual('allowUnsafe 后仍标高危', mod.validateWrite('UPDATE t SET a=1', { allowUnsafe: true }).destructive, true)
expectEqual('DROP 放行但标高危', mod.validateWrite('DROP TABLE t').destructive, true)
expectEqual('TRUNCATE 放行但标高危', mod.validateWrite('TRUNCATE TABLE t').destructive, true)
expectEqual('DROP DATABASE 拒绝', mod.validateWrite('DROP DATABASE app').ok, false)
expectEqual('GRANT 拒绝', mod.validateWrite('GRANT ALL ON *.* TO x').ok, false)
expectEqual('SET GLOBAL 拒绝', mod.validateWrite('SET GLOBAL max_connections=1').ok, false)
expectEqual('多语句拒绝', mod.validateWrite('INSERT INTO t VALUES(1); DROP TABLE t').ok, false)
expectEqual('字符串里的 DROP 不误判', mod.validateWrite("INSERT INTO t VALUES ('DROP TABLE x')").ok, true)

/**
 * 造一个只收集工具注册的假上下文。
 * @param config - 插件配置。
 * @returns 注册到的工具数组。
 */
function captureTools(config = {}) {
  const tools = []
  mod.apply({
    tools: { register: (tool) => tools.push(tool) },
    on: () => {},
    effect: (fn) => { fn(); return () => {} },
  }, config)
  return tools
}

const offTools = captureTools()
expectEqual('allowWrite=false 时不注册 mysql_execute', offTools.some((tool) => tool.name === 'mysql_execute'), false)

const writeTools = captureTools({
  allowWrite: true,
  connections: [{ id: 'dev', host: 'db', writable: false }],
})
const writeExecute = writeTools.find((tool) => tool.name === 'mysql_execute')
let writeError = ''
try {
  await writeExecute.execute({ sql: 'INSERT INTO t VALUES (1)', connection: 'dev' }, {})
} catch (error) {
  writeError = error instanceof Error ? error.message : String(error)
}
expectEqual('writable=false 时 execute 拒绝', writeError.includes('writable'), true)

// allowWrite 从 false 切到 true 时，volatile-update 应动态注册写工具。
const dynamicConfig = {
  allowWrite: false,
  connections: [{ id: 'dev', host: 'db', writable: true }],
}
const dynamicTools = []
let onVolatile
mod.apply({
  tools: {
    register: (tool) => {
      dynamicTools.push(tool)
      return () => {
        const index = dynamicTools.indexOf(tool)
        if (index >= 0) dynamicTools.splice(index, 1)
      }
    },
  },
  on: (event, listener) => { if (event === 'loader/volatile-update') onVolatile = listener },
  effect: (fn) => { fn(); return () => {} },
}, dynamicConfig)
expectEqual('动态注册：初始不注册写工具', dynamicTools.some((tool) => tool.name === 'mysql_execute'), false)
dynamicConfig.allowWrite = true
onVolatile()
expectEqual('动态注册：allowWrite=true 后注册写工具', dynamicTools.some((tool) => tool.name === 'mysql_execute'), true)
dynamicConfig.allowWrite = false
onVolatile()
expectEqual('动态注销：allowWrite=false 后移除写工具', dynamicTools.some((tool) => tool.name === 'mysql_execute'), false)

// --- 3. 设置页的活引用 -----------------------------------------------------
console.log('\nlive config')

const live = mod.resolveConnections({
  connections: { get: () => [{ id: 'live', host: '198.51.100.1', user: 'ro' }] },
  defaultConnection: { get: () => 'live' },
  maxRows: { get: () => 77 },
  guardBypass: { get: () => false },
})
expectEqual('活引用 connections 生效', live.connections[0].id, 'live')
expectEqual('活引用 defaultConnection 生效', live.defaultId, 'live')
expectEqual('活引用全局 maxRows 生效', live.connections[0].maxRows, 77)
expectEqual('活引用布尔字段生效', mod.resolvePolicy({ guardBypass: { get: () => false } }).guardBypass, false)
expectEqual('readLive 解引用', mod.readLive({ get: () => 42 }), 42)
expectEqual('readLive 普通值原样', mod.readLive(7), 7)

// --- 4. 连接管理器 ---------------------------------------------------------
console.log('\nconnection manager')

const base = multi.connections[0]
const manager = new mod.ConnectionManager()
const first = await manager.acquire(base)
const again = await manager.acquire(base)
expectEqual('相同配置复用同一个执行器', first === again, true)
const changed = await manager.acquire({ ...base, host: '198.51.100.9' })
expectEqual('配置变化后换新执行器', changed === first, false)
manager.prune(['prod'])
await manager.close()
expectEqual('close() 幂等且不抛错', true, true)

const lazy = mod.createConnectionRunner(base)
await lazy.close()
expectEqual('懒建连：没查询就 close 不报错', true, true)

// --- 5. 结果渲染 -----------------------------------------------------------
console.log('\nrender')

const text = mod.formatOutcome({
  rows: [{ id: 1, name: 'Ada' }],
  columns: ['id', 'name'],
  truncated: false,
  durationMs: 3,
}, 200, 'prod')
expectEqual('渲染首行带连接标识', text.startsWith('连接：prod；共 1 行'), true)
expectEqual('渲染包含列名', text.includes('id | name'), true)
expectEqual('渲染包含 JSON 段', text.includes('JSON:'), true)

// --- 5. 浏览器半边纯函数 ---------------------------------------------------
console.log('\nclient helpers')

const vm = await import('node:vm')
const clientCode = await readFile(join(pluginDir, 'lib', 'client.js'), 'utf8')
const registered = []
/** 迷你 hook 运行时：够把设置页渲染一遍，抓“渲染就炸”的错。 */
const hookSlots = []
const hookRefs = []
let hookCursor = 0
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => {
    const index = hookCursor++
    if (!(index in hookSlots)) hookSlots[index] = typeof initial === 'function' ? initial() : initial
    return [hookSlots[index], (next) => {
      hookSlots[index] = typeof next === 'function' ? next(hookSlots[index]) : next
    }]
  },
  useEffect: (fn) => { fn() },
  useRef: (initial) => {
    const index = hookCursor++
    if (!(index in hookRefs)) hookRefs[index] = { current: initial }
    return hookRefs[index]
  },
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}
const sandbox = {
  window: { __ModuleLoader__: { load: (row) => registered.push(row) } },
  document: {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, set textContent(value) {}, remove() {} }),
    head: { appendChild() {} },
  },
  require: (specifier) => {
    if (specifier === 'react') return react
    if (specifier === 'react/jsx-runtime') return { jsx: react.createElement, jsxs: react.createElement }
    throw new Error(`未知的客户端外部模块：${specifier}`)
  },
  console,
}
vm.runInNewContext(clientCode, sandbox, { filename: join('lib', 'client.js') })
const clientExports = registered[0]?.factory(sandbox.require)
const helpers = clientExports?.__test

if (helpers === undefined) {
  failures += 1
  console.log('  \u2717 client 未导出 __test 助手')
} else {
  const migrated = helpers.draftFromValue({ host: 'legacy', port: 3309, user: 'u' })
  expectEqual('空 connections 从老配置生成草稿', migrated.connections.length, 1)
  expectEqual('迁移草稿 id = default', migrated.connections[0].id, 'default')
  expectEqual('迁移草稿保留老 host', migrated.connections[0].host, 'legacy')
  expectEqual('迁移标记为 true', migrated.migrated, true)

  const seeded = helpers.draftFromValue({
    connections: [{ id: 'a' }, { id: 'b' }],
    defaultConnection: 'b',
    allowWrite: true,
  })
  expectEqual('默认连接沿用 defaultConnection', seeded.defaultId, 'b')
  expectEqual('全局 allowWrite 进入草稿', seeded.allowWrite, true)

  expectEqual('重复 id 被拦下', helpers.validateDraft([
    helpers.blankConnection('dup'),
    helpers.blankConnection('dup'),
  ], (key, params) => `${key}:${JSON.stringify(params ?? {})}`).length > 0, true)

  const normal = helpers.toConfigConnection({
    ...helpers.blankConnection('x'),
    port: '3307',
    writable: true,
    allowUnsafe: true,
    ssh: { ...helpers.blankConnection('x').ssh, enabled: true, port: '2222' },
  })
  expectEqual('端口转成数字', normal.port, 3307)
  expectEqual('SSH 端口转成数字', normal.ssh.port, 2222)
  expectEqual('writable 写回配置', normal.writable, true)
  expectEqual('allowUnsafe 写回配置', normal.allowUnsafe, true)

  expectEqual('按 schema 特征识别命名空间', helpers.findNamespace([
    { ns: 'other', schema: { type: 'object', dict: {} } },
    { ns: 'include:yxl-dsh-mysql-query', schema: { type: 'object', dict: { connections: 1, defaultConnection: 2 } } },
  ]), 'include:yxl-dsh-mysql-query')

  // 设置页写出的形状必须能过 host 的 schema，否则保存会被拒。
  const draft = helpers.blankConnection('schema-check')
  draft.ssh = { ...draft.ssh, enabled: true, host: 'jump', user: 'ops', password: 'p' }
  draft.writable = true
  draft.allowUnsafe = true
  const payload = helpers.toConfigConnection(draft)
  let schemaOk = true
  try {
    mod.Config({ connections: [payload], defaultConnection: 'schema-check', allowWrite: true })
  } catch (error) {
    schemaOk = false
    console.log(`      schema 拒绝：${error instanceof Error ? error.message : String(error)}`)
  }
  expectEqual('设置页写出的连接能过 host schema', schemaOk, true)

  // --- 6. 设置页真的能渲染出连接卡片 ---------------------------------------
  console.log('\nclient render')

  const value = {
    connections: [{
      id: 'prod',
      name: '生产',
      host: '192.0.2.10',
      port: 3309,
      user: 'root',
      password: 'p',
      passwordEnv: '',
      database: 'app',
      ssh: {
        enabled: true, host: '192.0.2.10', port: 22, user: 'root', password: 'x',
        privateKeyPath: '', passphrase: '', remoteHost: '', remotePort: 0,
        readyTimeoutMs: 15000, keepaliveIntervalMs: 15000,
      },
      maxRows: 0, inlineJsonMaxRows: 0, queryTimeoutMs: 0, connectionLimit: 0, poolIdleTimeoutMs: 0,
      writable: true,
      allowUnsafe: true,
    }],
    defaultConnection: 'prod',
    allowWrite: true,
    host: '127.0.0.1', port: 3306, user: 'root', password: '', database: '',
    ssh: { enabled: false, host: '', port: 22, user: '', password: '', privateKeyPath: '', passphrase: '', remoteHost: '', remotePort: 0, readyTimeoutMs: 15000, keepaliveIntervalMs: 15000 },
  }
  const form = {
    getSnapshot: () => ({ status: 'ready', value, revision: 1, writable: true }),
    subscribe: () => () => {},
    mutate: async () => true,
  }
  const describeFace = {
    getSnapshot: () => ({
      status: 'ready',
      view: { namespaces: [{ ns: 'yxl-dsh-mysql-query', schema: { type: 'object', dict: { connections: 1, defaultConnection: 2 } } }], writable: true, hasDocument: true },
      error: null,
    }),
    subscribe: () => () => {},
    ensure: async () => {},
  }
  let section
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    locale: { bind: () => (key) => key, register: () => () => {} },
    slots: {
      inject: (_name, register) => { register(); return () => {} },
      register: (options, Component) => { section = { options, Component }; return () => {} },
    },
    configForms: { describe: () => describeFace, get: () => form },
  }
  clientExports.apply(ctx)
  if (section === undefined) {
    failures += 1
    console.log('  \u2717 未注册设置页 section')
  } else {
    const face = section.options.inject()
    const store = face.hooks.mysqlQuerySettings
    const props = {
      t: (key) => key,
      useMysqlQuerySettings: (selector) => selector(store.getSnapshot()),
      save: async () => true,
    }
    let tree
    for (let pass = 0; pass < 3; pass += 1) {
      hookCursor = 0
      tree = section.Component(props)
    }
    expectEqual('设置页渲染出根节点', tree !== null && typeof tree === 'object' && tree.type === 'div', true)

    const texts = []
    const types = []
    const walk = (node) => {
      if (node === null || node === undefined) return
      if (typeof node === 'string' || typeof node === 'number') { texts.push(String(node)); return }
      if (Array.isArray(node)) { for (const child of node) walk(child); return }
      if (typeof node.type === 'function') { types.push(node.type.name); return }
      if (node.props !== null && typeof node.props === 'object') {
        for (const entry of Object.values(node.props)) {
          if (typeof entry === 'string' || typeof entry === 'number') texts.push(String(entry))
        }
      }
      walk(node.children)
    }
    walk(tree)
    expectEqual('渲染出新增连接按钮', texts.includes('add'), true)
    expectEqual('渲染出保存按钮', texts.includes('save'), true)
    expectEqual('渲染出一张连接卡片', types.filter((name) => name === 'ConnectionCard').length, 1)
    expectEqual('渲染出全局写开关', types.includes('Checkbox'), true)
    expectEqual('渲染出全局写提示块', texts.includes('mq-write-global'), true)
  }
}

console.log('')
if (failures > 0) {
  console.log(`行为校验失败：${failures} 项\n`)
  process.exit(1)
}
console.log('行为校验通过。\n')
