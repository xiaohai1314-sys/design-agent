using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Windows.Data.Pdf;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;
using Windows.Storage.Streams;

namespace RegIndexerCs;

internal static class PdfExtractor
{
    private const int MaxOcrPagesPerDoc = 80;

    internal static async Task<(List<(uint PageNo, string Text)> Pages, bool UsedOcr)> ExtractPagesAsync(
        string pdfPath,
        string pythonExe
    )
    {
        var pythonPages = await TryExtractViaPythonAsync(pdfPath, pythonExe);
        if (pythonPages.Count == 0)
        {
            // 解析器完全不可用时才整本走 OCR
            var ocrAll = await TryExtractViaWindowsOcrAsync(pdfPath, null);
            return (ocrAll, ocrAll.Count > 0);
        }

        // 逐页判空：只有「本页」没有数字文本时才对该页补 OCR。
        // 旧实现是全本任一页有字就整本跳过 OCR（封面文字即可绕过），扫描混排文档整本失识别。
        var emptyPages = pythonPages
            .Where(p => p.Text.Trim().Length < 10)
            .Select(p => p.PageNo)
            .ToHashSet();
        if (emptyPages.Count == 0) return (pythonPages, false);

        var ocrPages = await TryExtractViaWindowsOcrAsync(pdfPath, emptyPages);
        if (ocrPages.Count == 0) return (pythonPages, false);

        var ocrMap = ocrPages.ToDictionary(p => p.PageNo, p => p.Text);
        var merged = new List<(uint PageNo, string Text)>(pythonPages.Count);
        foreach (var (pno, txt) in pythonPages)
        {
            var rescued = txt.Trim().Length < 10
                && ocrMap.TryGetValue(pno, out var ocrTxt)
                && ocrTxt.Trim().Length > 0;
            merged.Add((pno, rescued ? ocrMap[pno] : txt));
        }
        var known = merged.Select(p => p.PageNo).ToHashSet();
        foreach (var (pno, txt) in ocrPages)
        {
            if (known.Add(pno)) merged.Add((pno, txt));
        }
        merged.Sort((a, b) => a.PageNo.CompareTo(b.PageNo));
        return (merged, true);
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

    /// <summary>
    /// Windows 10/11 原生 OCR（WinRT Data.Pdf + Media.Ocr，zh-Hans-CN）。
    /// onlyPages 为空时 OCR 整本（受单文档上限约束），否则只 OCR 指定页（1-based）。
    /// 超过单文档上限的页写入显式标记行，避免「后半本强条静默丢失」。
    /// </summary>
    private static async Task<List<(uint PageNo, string Text)>> TryExtractViaWindowsOcrAsync(
        string pdfPath,
        HashSet<uint>? onlyPages
    )
    {
        var results = new List<(uint, string)>();
        try
        {
            var ocrEngine = OcrEngine.TryCreateFromLanguage(new Language("zh-Hans-CN"))
                ?? OcrEngine.TryCreateFromUserProfileLanguages();
            if (ocrEngine is null) return results;

            var file = await StorageFile.GetFileFromPathAsync(Path.GetFullPath(pdfPath));
            var pdfDoc = await PdfDocument.LoadFromFileAsync(file);

            List<uint> targets;
            HashSet<uint> processed;
            if (onlyPages is null)
            {
                uint limit = Math.Min(pdfDoc.PageCount, (uint)MaxOcrPagesPerDoc);
                targets = Enumerable.Range(0, (int)limit).Select(i => (uint)i).ToList();
                processed = targets.Select(z => z + 1).ToHashSet();
                if (pdfDoc.PageCount > MaxOcrPagesPerDoc)
                {
                    for (uint p = (uint)MaxOcrPagesPerDoc + 1; p <= pdfDoc.PageCount; p++)
                    {
                        processed.Add(p);
                        results.Add((p, OcrSkippedMarker(p)));
                    }
                }
            }
            else
            {
                targets = onlyPages
                    .Where(p => p >= 1 && p <= pdfDoc.PageCount)
                    .OrderBy(p => p)
                    .Take(MaxOcrPagesPerDoc)
                    .Select(p => p - 1)
                    .ToList();
                processed = targets.Select(z => z + 1).ToHashSet();
                foreach (var p in onlyPages.Where(p => p >= 1 && p <= pdfDoc.PageCount && !processed.Contains(p)))
                {
                    processed.Add(p);
                    results.Add((p, OcrSkippedMarker(p)));
                }
            }

            foreach (var index in targets)
            {
                using var page = pdfDoc.GetPage(index);
                using var stream = new InMemoryRandomAccessStream();
                var renderOpts = new PdfPageRenderOptions
                {
                    DestinationWidth = (uint)Math.Clamp(page.Size.Width * 2.0, 1200, 2400)
                };
                await page.RenderToStreamAsync(stream, renderOpts);
                stream.Seek(0);

                var decoder = await BitmapDecoder.CreateAsync(stream);
                using var bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
                var ocrRes = await ocrEngine.RecognizeAsync(bitmap);
                var pageText = string.Join("\n", ocrRes.Lines.Select(l => l.Text));
                results.Add((index + 1, pageText));
            }
        }
        catch
        {
            // Windows OCR 不可用时静默回退
        }
        return results;
    }

    private static string OcrSkippedMarker(uint pageNo) =>
        $"【第 {pageNo} 页为扫描件：超过单文档 OCR 处理上限（{MaxOcrPagesPerDoc} 页），本条未识别】";
}
