import { defineConfig } from 'vitest/config'

/** 用线程池运行单测；测试文件不依赖真实数据库。 */
export default defineConfig({
  test: {
    pool: 'threads',
    include: ['test/**/*.test.ts'],
  },
})
