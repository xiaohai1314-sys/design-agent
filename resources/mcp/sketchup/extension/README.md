# SketchUp 扩展包放置目录

把上游 SketchUp MCP 扩展放在这里，应用就能在「连接器 → SketchUp → 安装插件」里一键装进各年份版本的插件目录。

需要的文件：

```
extension/
  su_mcp.rb          # 扩展加载入口
  su_mcp/            # 扩展实现目录（至少含 main.rb）
```

获取方式：从 `sketchup-mcp` 上游项目（MIT）下载 `.rbz` 后解压，或从已装好的 SketchUp 插件目录
（`%APPDATA%\SketchUp\SketchUp 20xx\SketchUp\Plugins`）复制出来。

注意：

- 内置 Python 服务连接 **127.0.0.1:9877**，上游扩展默认是 9876。安装时会自动把复制过去的 `.rb` 文件里的
  `9876` 改写成 `9877`，不需要手动改；如果你手动安装 `.rbz`，请自行把端口改成 9877。
- 没有这个目录时，面板只提供「打开插件目录」，不会假装安装成功。
