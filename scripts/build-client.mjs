#!/usr/bin/env node
/**
 * 把手写的浏览器半边 `client/client.js` 复制成 `lib/client.js`。
 *
 * 为什么不进 tsdown：客户端 bundle 不是普通 ESM，必须是
 * `window.__ModuleLoader__.load({ id, factory(require) {...} })` 的 lazy-CJS
 * 包装。官方包用内部 preset 生成；本插件只有一个页面，手写包装更直接，
 * 也不必为一页 UI 引入打包器。tsdown 负责 host 半边，本脚本负责 client 半边。
 *
 * 同时做两道最低限度的产物校验：
 *   1. 文件必须以 `window.__ModuleLoader__.load({` 开头；
 *   2. 用 stub 的 `window` / `document` / `require` 执行一遍，确认 factory
 *      能注册、能拿到 `apply` / `inject` 具名导出。
 */
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(pluginDir, 'client', 'client.js')
const target = join(pluginDir, 'lib', 'client.js')

/** bundle id 必须等于 package.json 的 name，改名时只改 package.json 一处。 */
const { name: packageName } = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))

const code = await readFile(source, 'utf8')
if (!code.trimStart().startsWith('window.__ModuleLoader__.load(')) {
  console.error(`client 源文件不是 __ModuleLoader__ 包装：${source}`)
  process.exit(1)
}

/** 极简 React stub：只够 factory 注册与 apply 时构造组件。 */
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => [initial, () => {}],
  useEffect: () => {},
  useRef: (initial) => ({ current: initial }),
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}

/** 执行一次 bundle，确认 factory 能返回插件面。 */
function verify(wrapper) {
  const registered = []
  const context = {
    window: { __ModuleLoader__: { load: (row) => registered.push(row) } },
    document: {
      querySelector: () => null,
      createElement: () => ({ dataset: {}, set textContent(value) {}, remove() {} }),
      head: { appendChild() {} },
    },
    require: (specifier) => {
      if (specifier === 'react') return reactStub
      if (specifier === 'react/jsx-runtime') return { jsx: reactStub.createElement, jsxs: reactStub.createElement }
      if (specifier === '@deepseek-ai/dsh-client-store') {
        return {
          createSnapshotStore: (initial) => {
            let value = initial
            return { get: () => value, set: (next) => { value = next }, getSnapshot: () => value, subscribe: () => () => {} }
          },
        }
      }
      throw new Error(`未知的客户端外部模块：${specifier}`)
    },
    console,
  }
  context.globalThis = context
  vm.runInNewContext(wrapper, context, { filename: target })

  if (registered.length !== 1) throw new Error(`应注册 1 个 bundle，实际 ${registered.length}`)
  const row = registered[0]
  if (row.id !== packageName) throw new Error(`bundle id 不对：${row.id}，应为 ${packageName}`)
  const exported = row.factory(context.require)
  if (typeof exported.apply !== 'function') throw new Error('client 缺具名导出 apply')
  if (typeof exported.inject !== 'string' && !Array.isArray(exported.inject)) throw new Error('client 缺具名导出 inject')
  // 用假 ctx 真跑一次 apply：能抓住“注册了就炸”的低级错误。
  const disposers = []
  const face = {
    getSnapshot: () => ({ status: 'idle', view: undefined, error: null }),
    subscribe: () => () => {},
    ensure: async () => {},
  }
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
    locale: { bind: () => (key) => key, register: () => () => {} },
    slots: {
      inject: (_name, register) => {
        const disposer = register()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      register: () => () => {},
    },
    configForms: {
      describe: () => face,
      get: () => ({
        getSnapshot: () => ({ status: 'loading', value: undefined, revision: undefined, writable: false }),
        subscribe: () => () => {},
        mutate: async () => true,
      }),
    },
  }
  exported.apply(ctx)
  for (const disposer of disposers.reverse()) disposer()
  return exported
}

verify(code)

await mkdir(dirname(target), { recursive: true })
await writeFile(target, code, 'utf8')

const size = (await stat(target)).size
console.log(`  \u2713 lib/client.js（${size} B，__ModuleLoader__ 包装已校验）`)
