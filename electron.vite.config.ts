import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'

// S4：打包后的界面加上内容安全策略。脚本只允许本地与内联（应用自身资源已全部打包）；
// 样式/字体/图片仍允许 https，供资料库与 Markdown 中的远程资源使用；
// connect-src 限定本地资源，即使出现注入也无法把数据通过 fetch/XHR 发往外部；
// 开发模式不注入（Vite 热更新需要内联脚本）。HTML 预览 iframe 使用 agent-preview:// 并带自己的 CSP。
const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' https:",
  "img-src 'self' data: blob: https: agent-preview:",
  "font-src 'self' data: https:",
  "media-src 'self' data: blob: https: agent-preview:",
  "worker-src 'self' blob:",
  "connect-src 'self' data: blob:",
  "frame-src 'self' blob: data: agent-preview:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'"
].join('; ')

function injectRendererCsp(): Plugin {
  return {
    name: 'design-agent-inject-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${RENDERER_CSP}" />`
      )
    }
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          runtime: resolve(__dirname, 'src/runtime/index.ts'),
          computeWorker: resolve(__dirname, 'src/main/computeWorker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    server: {
      // 本机 IPv6 回环不可用，固定 IPv4 否则 Electron 连不上 5173
      host: '127.0.0.1'
    },
    build: {
      rollupOptions: {
        output: {
          // 不强制 vendor 分块：重型库都走动态导入，由 Vite 自动拆成按需 chunk，
          // 避免共享的 CJS 辅助模块被打进 vendor 块、进而把整个块拖进首屏 preload。
          manualChunks: undefined
        }
      }
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), tailwindcss(), injectRendererCsp()]
  }
})
