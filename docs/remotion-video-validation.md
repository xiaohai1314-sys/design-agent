# 分享包验收记录

环境：Windows x64；本助手自带 Node.js 22.13.1；Remotion 4.0.539；本机已有 Microsoft Edge。

官方完整性：直接下载固定提交 30d4553ecd46fbc5212fd0ff006ae43af522158b 存档并核对 SHA-256；发布目录全部 293 个文件逐字节一致，含 12 个 SKILL.md，无缺失或额外文件。官方 front matter、description、正文、参考资料均原样保留。

初始化脚本：在新的较短项目路径执行 prepare，安装 257 个包；check 退出码 0；render-check 退出码 0。ffprobe 核对 H.264、960×540、30帧、1秒、28683字节。docs 优先返回分享包内完整官方入口，无须下载资料。

记录的异常：较深交付目录内首次安装两次在 esbuild 安装步骤退出 3221225477，随后在工作区较短新项目路径安装成功。根因未确定，不能承诺一定由路径长度引起。建议实际项目位于工作区较短子目录；异常处理见 INSTALL-TROUBLESHOOTING.md。

本验收未验证其他用户机器、其他操作系统，也未完成默认 Chrome Headless Shell 下载方式的端到端测试。浏览器优先复用本机可用版本并执行小样验证。
