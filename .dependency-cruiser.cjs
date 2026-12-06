/**
 * 依赖方向约束（ADR #13 遗留防线的一部分）。
 * 用法：npx depcruise --config .dependency-cruiser.cjs src
 */
module.exports = {
  forbidden: [
    // 1. 禁环：拆分时父子组件互导（PlanSidePanel ← PlanReviewModal）的教训
    {
      name: 'no-circular',
      severity: 'error',
      comment: '禁止循环依赖。组件间共享类型走 shared 模块（planReviewShared / workspaceState 等），禁止从父组件导入。',
      from: {},
      to: { circular: true }
    },
    // 2. 分层：shared 是最底层，谁都不许反向依赖上层
    {
      name: 'shared-is-leaf',
      severity: 'error',
      comment: 'src/shared 不许 import main/renderer/runtime/preload——shared 是三端共享的叶子层。',
      from: { path: '^src/shared' },
      to: { path: '^src/(main|renderer|runtime|preload)' }
    },
    // 3. 接触层唯一：LangChain 只经 modelAdapter（P1-3 成果固化为机器规则）
    {
      name: 'langchain-only-via-adapter',
      severity: 'error',
      comment: 'runtime 里只有 modelAdapter.ts 允许直接 import @langchain/*；其余模块经 modelAdapter 的导出使用。',
      from: { path: '^src/runtime', pathNot: ['^src/runtime/modelAdapter'] },
      to: { path: 'node_modules/@langchain' }
    },
    // 4. store 切片不碰组件层（防 store 反向依赖 UI）
    {
      name: 'store-slices-no-components',
      severity: 'error',
      comment: 'store 及其切片不许 import 组件——数据层不得依赖视图层。',
      from: { path: '^src/renderer/src/store' },
      to: { path: '^src/renderer/src/(components|App)' }
    },
    // 5. 渲染层不许 import main 进程模块
    {
      name: 'renderer-no-main',
      severity: 'error',
      comment: '渲染层不得 import main 进程代码，跨进程只经 preload 暴露的 window.designAgent。',
      from: { path: '^src/renderer' },
      to: { path: '^src/(main|preload/(?!index))' }
    }
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^(fs|path|crypto|util|child_process|os|events|stream|http|https|url|zlib|module|fs/promises)(/|\.js)?$' },
    tsConfig: { fileName: 'tsconfig.web.json' }
  }
}
