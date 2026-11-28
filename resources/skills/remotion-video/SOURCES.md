# 来源、版本和分发

此包是 Remotion 官方完整技能资料与本助手运行环境补充的组合，不是 Remotion 官方独立产品。

- 主仓库：https://github.com/remotion-dev/remotion/tree/main/packages/skills
- 官方发布仓库：https://github.com/remotion-dev/skills
- 固定提交：30d4553ecd46fbc5212fd0ff006ae43af522158b
- 资料版本：4.0.539
- 存档：https://codeload.github.com/remotion-dev/skills/zip/30d4553ecd46fbc5212fd0ff006ae43af522158b
- 存档 SHA-256：9415e530efccaa73265842f589e97216e49e2de5ec156521ede6e5101bf36d69

## 原文保留范围

分享 ZIP 的 official/ 包含固定提交存档中的全部发布文件。保留每个 SKILL.md 的完整 description、front matter、正文、参考文件、代码和图片，不摘要、不改写、不裁剪。保持文件相对路径。official-manifest.json 记录逐文件 SHA-256；打包时逐字节比对。official-entry.md 为原始入口的冗余副本；阅读相对链接时以 official 内原文件为准。

根 SKILL.md、scripts/bootstrap.py 和本说明属于额外的环境适配内容，不替代任何官方制作知识。若当前本机安装尚未含 official 目录，docs 命令可取回固定版本完整资料；正式分享包已内置这些资料，默认无需再次下载文档。

## 依赖按需安装

不打包 Node.js、node_modules、Chromium、平台编码二进制或用户项目。接收方助手读取自己的运行时路径，复用内置 Node.js；第一次制作时在项目内安装依赖，第一次导出时准备浏览器。之后复用本地缓存。不同系统需安装对应系统二进制。

直接依赖锁定版本，首次安装生成 package-lock.json。其他机器的首次传递依赖解析可能不同；后续保留锁文件。使用本机已有 Chrome/Edge 必须先验证兼容性。

## 接收方使用

将 ZIP 中 remotion-video-lazy 文件夹作为用户技能导入本助手，保持所有子目录，对助手说“用 Remotion 制作……视频”。无需用户手动安装 Node.js；首次运行依赖下载仍需联网。此包不承诺首次使用离线可运行。

## 许可

保留上游所有来源和声明，不将官方内容重新授权为 MIT。Remotion 软件的许可原文见 https://github.com/remotion-dev/remotion/blob/main/LICENSE.md 。软件的商业使用资格以官方原文为准；技能分发不增加软件授权。

此前已验证 Windows x64、Node.js 22.13.1、Remotion 4.0.539 使用本机 Edge 导出 H.264。默认专用浏览器自动下载尚未完成端到端验证。分享包自身的验收结果记录于交付目录的验证报告。
