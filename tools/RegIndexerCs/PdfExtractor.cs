using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace RegIndexerCs;

/// <summary>
/// PDF 文本层提取：只读 PDF 自带的文本层，不在应用内做 OCR。
/// 扫描件请先用 ABBYY 等工具转成带文本层的可搜索 PDF 再入库——应用内 OCR
/// 逐页渲染识别既慢（几百页要十几分钟）又容易把版面识别错，不再作为兜底。
/// </summary>
internal static class PdfExtractor
{
    internal static async Task<List<(uint PageNo, string Text)>> ExtractPagesAsync(
        string pdfPath,
        string pythonExe
    )
    {
        return await TryExtractViaPythonAsync(pdfPath, pythonExe);
    }

    private static async Task<List<(uint PageNo, string Text)>> TryExtractViaPythonAsync(
        string pdfPath,
        string pythonExe
    )
    {
        if (string.IsNullOrWhiteSpace(pythonExe)) return [];

        const string pyCode = """
import json, sys
p = sys.argv[1]
pages = []
try:
    import fitz
    doc = fitz.open(p)
    for i, page in enumerate(doc):
        pages.append([i + 1, page.get_text("text") or ""])
except Exception:
    try:
        from pypdf import PdfReader
        reader = PdfReader(p)
        for i, page in enumerate(reader.pages):
            pages.append([i + 1, page.extract_text() or ""])
    except Exception:
        pages = []
sys.stdout.buffer.write(json.dumps(pages, ensure_ascii=False).encode("utf-8"))
""";

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = pythonExe,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            psi.ArgumentList.Add("-c");
            psi.ArgumentList.Add(pyCode);
            psi.ArgumentList.Add(pdfPath);

            using var proc = Process.Start(psi);
            if (proc is null) return [];
            // stderr 必须在等待期间持续排空：Python traceback 超过管道缓冲（4KB）会阻塞子进程写，
            // 父进程同步读 stdout 时两边互等形成死锁
            var errTask = proc.StandardError.ReadToEndAsync();
            var outTask = proc.StandardOutput.ReadToEndAsync();
            if (!proc.WaitForExit(45000))
            {
                try { proc.Kill(true); } catch { }
                await Task.WhenAny(errTask, Task.Delay(2000));
                return [];
            }
            var jsonOut = await outTask;
            await Task.WhenAny(errTask, Task.Delay(2000)); // 只为排空管道，内容丢弃
            if (proc.ExitCode != 0 || string.IsNullOrWhiteSpace(jsonOut)) return [];

            using var doc = JsonDocument.Parse(jsonOut);
            var list = new List<(uint, string)>();
            foreach (var item in doc.RootElement.EnumerateArray())
            {
                if (item.GetArrayLength() >= 2)
                {
                    uint pno = item[0].GetUInt32();
                    string txt = item[1].GetString() ?? string.Empty;
                    list.Add((pno, txt));
                }
            }
            return list;
        }
        catch
        {
            return [];
        }
    }
}
