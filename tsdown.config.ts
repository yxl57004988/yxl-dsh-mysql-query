import { defineConfig } from 'tsdown'

/**
 * DSH 加载的是 package.json 的 `main` / `exports`，不是源码目录，
 * 因此构建必须产出 lib/index.js（host 半边）。
 *
 * 浏览器半边不是普通 ESM——宿主侧的 client-modules 要求它自带
 * `window.__ModuleLoader__.load({id, factory})` 包装（lazy CJS 表），
 * 由 scripts/build-client.mjs 从 client/client.js 复制并校验为 lib/client.js。
 */
export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  dts: true,
  clean: true,
  sourcemap: true,
  // ssh2 保持 external：它是 CJS，内部用 __dirname 定位 pagent.exe，打进
  // ESM 产物会直接 `ReferenceError: __dirname is not defined`。
  outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
})
