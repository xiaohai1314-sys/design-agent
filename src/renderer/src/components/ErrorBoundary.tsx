import React from 'react'

interface ErrorBoundaryProps {
  children: React.ReactNode
  /** 面板名，用于降级提示与日志定位 */
  name?: string
}

interface ErrorBoundaryState {
  error: Error | null
}

/**
 * 面板级错误边界：单个重型面板（画布/CAD/3D/PPT/Mermaid）渲染崩溃时降级为可重载提示，
 * 不拖垮整个界面。事件回调里的异常仍需各自的 try/catch，ErrorBoundary 只兜渲染阶段。
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(
      `[ErrorBoundary${this.props.name ? `:${this.props.name}` : ''}]`,
      error,
      info.componentStack
    )
  }

  private reset = (): void => {
    this.setState({ error: null })
  }

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex flex-col items-center justify-center gap-3 h-full min-h-[160px] p-6 text-center">
        <div className="text-sm font-medium text-ink">
          {this.props.name ? `「${this.props.name}」加载失败` : '面板加载失败'}
        </div>
        <div className="max-w-md text-xs text-muted-ink break-all">
          {this.state.error.message || String(this.state.error)}
        </div>
        <button
          type="button"
          onClick={this.reset}
          className="px-3 py-1.5 rounded-lg bg-brand text-white text-xs hover:opacity-90 cursor-pointer"
        >
          重新加载面板
        </button>
      </div>
    )
  }
}
