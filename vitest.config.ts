import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared')
    }
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    /**
     * 覆盖率口径（ADR 补档，2026-12-04）：
     * 60% 线只对「runtime 纯逻辑层」生效——纯函数与文件读写模块，无网络/进程依赖。
     * 不计入：index.ts 主循环与 turn* 骨架（462 行冻结线，走 verify-runtime e2e 15 场景）、
     * tools/ 服务包装层（DynamicStructuredTool 外壳 + 子进程/网络调用，同样由 e2e 覆盖）。
     * thresholds 用 lines/functions/statements，低于线 test:coverage 直接失败（CI 拦截）。
     * 日常 test:unit 不开覆盖率（快）；npm run test:coverage 才统计并执法。
     */
    coverage: {
      enabled: false,
      provider: 'v8',
      include: ['src/runtime/**'],
      exclude: ['src/runtime/index.ts', 'src/runtime/turn*.ts', 'src/runtime/tools/**', 'tests/**'],
      thresholds: {
        lines: 60,
        functions: 60,
        statements: 60
      }
    }
  }
})
