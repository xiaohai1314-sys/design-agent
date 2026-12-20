/**
 * electron-builder afterPack 钩子（Windows）：
 *
 * 打包产物会继承工作区目录的完整性标签。若工作区被沙箱工具标成 Low Mandatory Level
 * （icacls 可见 `Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)`），win-unpacked
 * 下的 exe 也会带 Low 标签，启动时 Electron 的 install_dir_access.cc 沙箱自检
 * （低完整性令牌能否读取安装目录的 icudtl.dat）会失败并 FATAL 崩溃（退出码 0x80000003）。
 *
 * 这里在打包后把输出目录重置为 Medium，并授予 ALL APPLICATION PACKAGES 读取权限
 * （Chromium 沙箱子进程以 AppContainer/低完整性令牌读取安装目录需要该 ACE）。
 */
const { execFileSync } = require('node:child_process')

function runIcacls(args) {
  try {
    execFileSync('icacls', args, { stdio: 'ignore' })
  } catch (err) {
    console.warn(`[afterPack] icacls ${args.join(' ')} 失败：${err.message}`)
  }
}

module.exports = async function afterPack(context) {
  if (process.platform !== 'win32') return
  const appOutDir = context.appOutDir
  if (!appOutDir) return
  runIcacls([appOutDir, '/setintegritylevel', '(OI)(CI)Medium', '/T', '/C'])
  runIcacls([appOutDir, '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '/T', '/C'])
}
