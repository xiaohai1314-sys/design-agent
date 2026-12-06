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
     * 覆盖率口径（ADR 补档，2026-12-04；2026-12-06 扩充）：
     * 主覆盖率门禁覆盖「runtime 纯逻辑层 + main 安全/工具 + shared 纯函数 +
     * renderer 纯逻辑 store/工具」——都是无 Electron 窗口、无网络、无子进程依赖的模块。
     * 不计入：runtime/index.ts 主循环与 turn* 骨架（走 verify-runtime e2e）、
     * tools/ 服务包装层（DynamicStructuredTool 外壳 + 子进程/网络调用，同样由 e2e 覆盖）、
     * main/ipc/* 与 React 组件（由 ipcChannelsContract 与 UI 冒烟覆盖）。
     * thresholds 用 lines/functions/statements，低于线 test:coverage 直接失败（CI 拦截）。
     * 日常 test:unit 不开覆盖率（快）；npm run test:coverage 才统计并执法。
     */
    coverage: {
      enabled: false,
      provider: 'v8',
      include: [
        'src/runtime/**',
        'src/main/{security,thumbCache,byteRange,previewProtocol,urlOrigin}.ts',
        'src/main/ipc/settingsFolderGuard.ts',
        'src/main/{cadParse,modelConvert,clipCompute,computePool}.ts',
        'src/shared/{workspacePaths,urlOrigin,imageChannels,clipModel,fileSnapshots,modelingTypes}.ts',
        'src/renderer/src/store/slices/**',
        'src/renderer/src/{taskSummary,imageRecipes,quickChips,videoPrompt,historyRail}.ts'
      ],
      exclude: [
        'src/runtime/index.ts',
        'src/runtime/turn*.ts',
        'src/runtime/tools/**',
        'src/main/computePool.ts',
        'src/renderer/src/store/slices/**',
        'tests/**'
      ],
      thresholds: {
        lines: 60,
        functions: 60,
        statements: 60
      }
    }
  }
})
