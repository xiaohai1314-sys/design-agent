import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import { rmSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
let tmpDir = null;
const BOM = '\uFEFF';
export async function ensureTmpDir() {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'illustrator-mcp-'));
}
export function createTempFiles() {
    if (!tmpDir)
        throw new Error('Temp directory not initialized. Call ensureTmpDir() first.');
    const id = randomUUID();
    const ext = process.platform === 'win32' ? 'ps1' : 'scpt';
    return {
        id,
        paramsPath: path.join(tmpDir, `params-${id}.json`),
        scriptPath: path.join(tmpDir, `script-${id}.jsx`),
        runnerPath: path.join(tmpDir, `run-${id}.${ext}`),
        resultPath: path.join(tmpDir, `result-${id}.json`),
    };
}
export async function writeParams(paramsPath, params) {
    await fs.writeFile(paramsPath, JSON.stringify(params ?? {}), 'utf-8');
}
export async function writeJsx(scriptPath, jsxCode) {
    await fs.writeFile(scriptPath, BOM + jsxCode, 'utf-8');
}
/** macOS 用 AppleScript 生成 */
export async function writeAppleScript(scptPath, scriptPath, options) {
    const escaped = scriptPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const activateLine = options?.activate ? '\n  activate' : '';
    const jsxLine = `  do javascript of file "${escaped}"`;
    let script;
    if (options?.appPath) {
        // appPath 指定時: フルパスで tell して特定バージョンに接続
        // 複数バージョン同時起動時でも正しいバージョンに接続できる
        const appPathEscaped = options.appPath.replace(/"/g, '\\"');
        script = [
            `tell application "${appPathEscaped}"${activateLine}`,
            jsxLine,
            'end tell',
        ].join('\n');
    }
    else {
        // デフォルト: 通常の接続
        script = [
            `tell application "Adobe Illustrator"${activateLine}`,
            jsxLine,
            'end tell',
        ].join('\n');
    }
    await fs.writeFile(scptPath, script, 'utf-8');
}
/** Windows 用 PowerShell スクリプト生成 */
export async function writePowerShellScript(ps1Path, scriptPath, options) {
    // ExtendScript の File() はスラッシュ区切りを要求
    const jsxPathForward = scriptPath.replace(/\\/g, '/');
    const jsxPathEscaped = jsxPathForward.replace(/'/g, "\\'");
    // appPath 指定時: 起動済みイラレがなければ指定バージョンを起動
    // COM はバージョン別 ProgID がないため、複数バージョン同時起動時の切り替えは不可
    const launchLines = options?.appPath
        ? [
            '  # 起動済みの Illustrator があればそちらを優先',
            '  if (-not (Get-Process -Name "Illustrator" -ErrorAction SilentlyContinue)) {',
            `    Start-Process "${options.appPath.replace(/"/g, '`"')}"`,
            '    Start-Sleep -Seconds 5',
            '  }',
        ]
        : [];
    // Illustrator 2026+ では COM の Visible プロパティが read-only のため、
    // フォアグラウンド化には WScript.Shell の AppActivate を使う
    const activateLines = options?.activate
        ? [
            '  try {',
            '    $wsh = New-Object -ComObject "WScript.Shell"',
            '    $wsh.AppActivate("Adobe Illustrator") | Out-Null',
            '  } catch {}',
        ]
        : [];
    const lines = [
        'try {',
        ...launchLines,
        '  $ai = New-Object -ComObject "Illustrator.Application" -ErrorAction Stop',
        ...activateLines,
        `  $ai.DoJavaScript("$.evalFile(new File('${jsxPathEscaped}'))")`,
        '} catch {',
        '  Write-Error "Illustrator COM automation failed: $_"',
        '  exit 1',
        '}',
    ];
    await fs.writeFile(ps1Path, lines.join('\n'), 'utf-8');
}
export async function readResult(resultPath) {
    const raw = await fs.readFile(resultPath, 'utf-8');
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
}
export async function cleanupTempFiles(files) {
    const paths = [
        files.paramsPath,
        files.scriptPath,
        files.runnerPath,
        files.resultPath,
    ];
    const results = await Promise.allSettled(paths.map((p) => fs.unlink(p)));
    results.forEach((result, index) => {
        if (result.status === 'rejected' && !isIgnorableCleanupError(result.reason)) {
            console.warn('Failed to clean up temp file:', paths[index], result.reason);
        }
    });
}
export function cleanupTmpDirSync() {
    if (!tmpDir)
        return;
    try {
        rmSync(tmpDir, { recursive: true, force: true });
    }
    catch (e) {
        console.warn('Failed to clean up temp directory:', tmpDir, e);
    }
}
function isIgnorableCleanupError(error) {
    return (typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'ENOENT');
}
//# sourceMappingURL=file-transport.js.map