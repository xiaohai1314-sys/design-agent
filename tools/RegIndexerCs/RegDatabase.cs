using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace RegIndexerCs;

internal sealed record SyncSummary(
    [property: JsonPropertyName("folder")] string Folder,
    [property: JsonPropertyName("total_files")] int TotalFiles,
    [property: JsonPropertyName("added_or_updated")] int AddedOrUpdated,
    [property: JsonPropertyName("skipped_cached")] int SkippedCached,
    [property: JsonPropertyName("removed")] int Removed,
    [property: JsonPropertyName("failed_files")] List<string> FailedFiles
);

internal sealed record SearchHitChunk(
    [property: JsonPropertyName("cite")] string Cite,
    [property: JsonPropertyName("standardName")] string StandardName,
    [property: JsonPropertyName("standardNo")] string StandardNo,
    [property: JsonPropertyName("clauseId")] string ClauseId,
    [property: JsonPropertyName("pageNo")] uint PageNo,
    [property: JsonPropertyName("text")] string Text,
    [property: JsonPropertyName("explanation"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Explanation,
    [property: JsonPropertyName("validityStatus")] string ValidityStatus,
    [property: JsonPropertyName("supersededBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SupersededBy,
    [property: JsonPropertyName("warningText"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? WarningText,
    [property: JsonPropertyName("isMandatory")] bool IsMandatory,
    [property: JsonPropertyName("sourceFile")] string SourceFile,
    [property: JsonPropertyName("score")] long Score
);

internal sealed record QueryResponse(
    [property: JsonPropertyName("indexedDocs")] int IndexedDocs,
    [property: JsonPropertyName("indexedPages")] int IndexedPages,
    [property: JsonPropertyName("totalHits")] int TotalHits,
    [property: JsonPropertyName("queryMs")] double QueryMs,
    [property: JsonPropertyName("chunks")] List<SearchHitChunk> Chunks
);

internal sealed record StatsResponse(
    [property: JsonPropertyName("indexedDocs")] int IndexedDocs,
    [property: JsonPropertyName("totalPages")] int TotalPages,
    [property: JsonPropertyName("scannedOnlyDocs")] int ScannedOnlyDocs,
    [property: JsonPropertyName("sampleFiles")] List<string> SampleFiles
);

internal sealed record DocumentListRow(
    [property: JsonPropertyName("filePath")] string FilePath,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("standardCode")] string StandardCode,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("statusLabel")] string StatusLabel,
    [property: JsonPropertyName("pageCount")] int PageCount,
    [property: JsonPropertyName("indexStatus")] string IndexStatus,
    [property: JsonPropertyName("fileSize")] long FileSize,
    [property: JsonPropertyName("fileMtime")] long FileMtime,
    [property: JsonPropertyName("warningText"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? WarningText
);

internal sealed record DocumentListResponse(
    [property: JsonPropertyName("documents")] List<DocumentListRow> Documents
);

internal sealed record NeighborsResponse(
    [property: JsonPropertyName("found")] bool Found,
    [property: JsonPropertyName("cite")] string Cite,
    [property: JsonPropertyName("standardNo")] string StandardNo,
    [property: JsonPropertyName("standardName")] string StandardName,
    [property: JsonPropertyName("chunks")] List<SearchHitChunk> Chunks
);

internal static partial class RegDatabase
{
    // 5：移除应用内 OCR、无文本层页不再写标记行；旧库需全量重建一次
    // 6：纯文本切块改为按条文号边界切分（废除 ~950 字切片）；旧库需全量重建一次
    private const long IndexSchemaVersion = 6;

    /// <summary>OpenAndInit 的建表/迁移版本：与索引版本同步，避免每次打开都跑 DDL 拿写锁。</summary>
    private const long OpenInitVersion = 5;

    /// <summary>单页最多切出的条文行数：异常排版（整页表格/图签）下防止一页炸成上千行。</summary>
    private const int MaxClauseRowsPerPage = 200;

    [GeneratedRegex(@"^第?\s*(\d{1,3}(?:\s*\.\s*\d{1,3}){1,4}[A-Za-z]?)\s*[条款]?")]
    private static partial Regex ClauseLineRegex();

    /// <summary>短标题行（5.2.1 / 第5.2.1条）：HTML 的 h 标签常把条号单独成段，需要拼回下一条正文</summary>
    [GeneratedRegex(@"^(?:第\s*)?\d{1,3}(?:\s*\.\s*\d{1,3}){1,4}[A-Za-z]?\s*[条款]?$")]
    private static partial Regex ClauseHeadingRegex();

    /// <summary>条号归一：OCR / ABBYY 导出常在数字里塞空格（4. 1. 1），入库条号一律去空格</summary>
    private static string NormClauseId(string id) => Regex.Replace(id, @"\s+", "");

    /// <summary>章标题行（第5章 … / 附录A …）：结构边界，自成一块，不粘连相邻条文</summary>
    [GeneratedRegex(@"^(第\s*\d{1,3}\s*章|附录\s*[A-Z])")]
    private static partial Regex ChapterHeadingRegex();

    /// <summary>附录条号（A.0.1 / B.1.2 …）：字母打头，ClauseLineRegex 覆盖不到</summary>
    [GeneratedRegex(@"^([A-Z](?:\.\d{1,3}){2,3})[条款]?\s")]
    private static partial Regex AppendixClauseRegex();

    [GeneratedRegex(@"^(\d{1,3}(?:\.\d{1,3}){2,})([A-Za-z])?$")]
    private static partial Regex ClauseAnchorRegex();

    [GeneratedRegex(@"必须|严禁|不得|不应")]
    private static partial Regex MandatoryRegex();

    [GeneratedRegex(@"[\s\p{C}]+")]
    private static partial Regex MandatoryNoiseRegex();

    /// <summary>
    /// 先剥掉空白与控制字符再判强条：OCR 会把「不得」拆成「不　得」或插入零宽字符，
    /// 直接对原文匹配会漏判。与前端 shared/regulationMandatory.ts 口径一致。
    /// </summary>
    private static bool IsMandatoryText(string text) =>
        MandatoryRegex().IsMatch(MandatoryNoiseRegex().Replace(text, ""));

    private sealed record ParsedPageRow(
        uint PageNo,
        string ClauseId,
        string Cite,
        string RowStdName,
        string RowStdNo,
        string RowValidity,
        string RowSupersededBy,
        string RowWarningText,
        string Explanation,
        bool IsMandatory,
        string Text
    );

    internal static SqliteConnection OpenAndInit(string dbPath)
    {
        var dir = Path.GetDirectoryName(Path.GetFullPath(dbPath));
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        var conn = new SqliteConnection($"Data Source={dbPath}");
        conn.Open();

        // 并发检索与后台重建索引同时命中同一库时等待而不是直接 SQLITE_BUSY 失败
        ExecutePragma(conn, "PRAGMA busy_timeout = 5000;");

        // 建表/迁移只在首次打开或版本落后时执行：此前每次 query 都跑一遍 DDL 与 ALTER 试探，
        // 每次检索都要拿写锁，与并发查询互相拖累
        long userVersion = PragmaLong(conn, "PRAGMA user_version");
        if (userVersion < OpenInitVersion || !TableExists(conn, "reg_documents"))
        {
            InitSchema(conn);
            ExecutePragma(conn, $"PRAGMA user_version = {OpenInitVersion};");
        }

        return conn;
    }

    private static void InitSchema(SqliteConnection conn)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS reg_documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_path TEXT NOT NULL UNIQUE,
                doc_title TEXT NOT NULL,
                standard_code TEXT NOT NULL,
                status TEXT NOT NULL,
                status_label TEXT NOT NULL,
                is_full_text_mandatory INTEGER NOT NULL DEFAULT 0,
                superseded_by TEXT,
                warning_text TEXT,
                file_size INTEGER NOT NULL DEFAULT 0,
                file_mtime INTEGER NOT NULL DEFAULT 0,
                file_hash TEXT NOT NULL DEFAULT '',
                source_format TEXT NOT NULL DEFAULT 'pdf',
                page_count INTEGER NOT NULL DEFAULT 0,
                text_page_count INTEGER NOT NULL DEFAULT 0,
                index_status TEXT NOT NULL DEFAULT 'indexed',
                schema_version INTEGER NOT NULL DEFAULT 2,
                indexed_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_reg_docs_path ON reg_documents(file_path);
            CREATE INDEX IF NOT EXISTS idx_reg_docs_code ON reg_documents(standard_code);

            CREATE TABLE IF NOT EXISTS reg_pages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id INTEGER NOT NULL REFERENCES reg_documents(id) ON DELETE CASCADE,
                page_no INTEGER NOT NULL,
                clause_id TEXT NOT NULL DEFAULT '',
                cite TEXT NOT NULL DEFAULT '',
                row_std_name TEXT NOT NULL DEFAULT '',
                row_std_no TEXT NOT NULL DEFAULT '',
                row_validity TEXT NOT NULL DEFAULT '',
                explanation TEXT NOT NULL DEFAULT '',
                is_mandatory INTEGER NOT NULL DEFAULT 0,
                page_text TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_reg_pages_doc_page ON reg_pages(doc_id, page_no);

            CREATE VIRTUAL TABLE IF NOT EXISTS reg_pages_fts USING fts5(
                fts_tokens,
                tokenize='unicode61'
            );
            """;
        cmd.ExecuteNonQuery();

        // 旧版建表语句含 content=''，删改文件时会触发 cannot DELETE from contentless fts5 table；
        // 检测到旧表定义时重建为标准 FTS5 表，并触发后续按 IndexSchemaVersion=3 全量重建索引
        using (var chk = conn.CreateCommand())
        {
            chk.CommandText = "SELECT sql FROM sqlite_master WHERE type='table' AND name='reg_pages_fts'";
            var ftsSql = chk.ExecuteScalar() as string ?? string.Empty;
            if (ftsSql.Contains("content=''", StringComparison.OrdinalIgnoreCase))
            {
                using var mig = conn.CreateCommand();
                mig.CommandText = """
                    DROP TABLE IF EXISTS reg_pages_fts;
                    DELETE FROM reg_pages;
                    DELETE FROM reg_documents;
                    CREATE VIRTUAL TABLE reg_pages_fts USING fts5(
                        fts_tokens,
                        tokenize='unicode61'
                    );
                    """;
                mig.ExecuteNonQuery();
            }
        }

        foreach (var colDef in new[]
        {
            "cite TEXT NOT NULL DEFAULT ''",
            "row_std_name TEXT NOT NULL DEFAULT ''",
            "row_std_no TEXT NOT NULL DEFAULT ''",
            "row_validity TEXT NOT NULL DEFAULT ''",
            "row_superseded_by TEXT NOT NULL DEFAULT ''",
            "row_warning_text TEXT NOT NULL DEFAULT ''"
        })
        {
            try
            {
                using var alter = conn.CreateCommand();
                alter.CommandText = $"ALTER TABLE reg_pages ADD COLUMN {colDef}";
                alter.ExecuteNonQuery();
            }
            catch
            {
                // 已存在时忽略
            }
        }
    }

    internal static async Task<SyncSummary> SyncFolderAsync(SqliteConnection conn, string folder, string pythonExe)
    {
        var normRoot = Path.GetFullPath(folder).Replace('\\', '/');
        var failed = new List<string>();
        if (!Directory.Exists(folder))
        {
            return new SyncSummary(normRoot, 0, 0, 0, 0, failed);
        }

        var diskFiles = new Dictionary<string, FileInfo>(StringComparer.Ordinal);
        foreach (var file in EnumerateRegFiles(folder))
        {
            var key = file.FullName.Replace('\\', '/');
            diskFiles[key] = file;
        }

        var cachedDocs = new Dictionary<string, (long Id, long Size, long Mtime, long SchemaVer)>(StringComparer.Ordinal);
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = "SELECT id, file_path, file_size, file_mtime, schema_version FROM reg_documents";
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                cachedDocs[reader.GetString(1)] = (reader.GetInt64(0), reader.GetInt64(2), reader.GetInt64(3), reader.GetInt64(4));
            }
        }

        int removed = 0;
        foreach (var kv in cachedDocs)
        {
            if (diskFiles.ContainsKey(kv.Key)) continue;
            using var tx = conn.BeginTransaction();
            DeleteDocById(conn, tx, kv.Value.Id);
            tx.Commit();
            removed++;
        }

        int addedOrUpdated = 0;
        int skipped = 0;

        foreach (var kv in diskFiles)
        {
            var pathKey = kv.Key;
            var fi = kv.Value;
            long size = fi.Length;
            long mtime = new DateTimeOffset(fi.LastWriteTimeUtc).ToUnixTimeSeconds();

            if (cachedDocs.TryGetValue(pathKey, out var cached) &&
                cached.Size == size &&
                cached.Mtime == mtime &&
                cached.SchemaVer == IndexSchemaVersion)
            {
                skipped++;
                continue;
            }

            var ext = fi.Extension.ToLowerInvariant().TrimStart('.');
            var docTitle = Path.GetFileNameWithoutExtension(fi.Name);
            List<ParsedPageRow> pageRows = [];
            string indexStatus = "indexed";

            int pageCount = 0;
            int textPageCount = 0;
            try
            {
                if (ext == "pdf")
                {
                    var extracted = await PdfExtractor.ExtractPagesAsync(fi.FullName, pythonExe);
                    // 提取器不可用（Python / PyMuPDF 缺失、进程超时）与「扫描件没有文本层」是两回事：
                    // 前者要报失败，不能误标成 scanned 让用户去转可搜索 PDF。
                    if (extracted.Count == 0)
                    {
                        throw new InvalidDataException("PDF 文本层提取失败：检查内置 Python / PyMuPDF 是否可用");
                    }
                    var cleaned = extracted
                        .Select(p => (p.PageNo, Text: SanitizeLines(p.Text)))
                        .ToList();
                    DedupeRepeatedMargins(cleaned);
                    pageCount = cleaned.Count;
                    textPageCount = cleaned.Count(p => p.Text.Trim().Length >= 10);
                    if (textPageCount == 0) indexStatus = "scanned";
                    else if (textPageCount < pageCount) indexStatus = "partial";

                    foreach (var (pno, text) in cleaned)
                    {
                        if (string.IsNullOrWhiteSpace(text)) continue;
                        pageRows.AddRange(SplitPageIntoClauseRows(pno, text));
                    }
                }
                else if (ext is "md" or "txt")
                {
                    pageRows = ExtractMarkdownOrText(fi.FullName);
                }
                else if (ext == "docx")
                {
                    pageRows = ExtractDocxChunks(fi.FullName);
                }
                else if (ext is "html" or "htm")
                {
                    pageRows = ExtractHtmlChunks(fi.FullName);
                }
                else if (ext == "json")
                {
                    pageRows = ExtractJsonChunks(fi.FullName, docTitle);
                }
                if (pageCount == 0)
                {
                    pageCount = pageRows.Count;
                    textPageCount = pageRows.Count;
                }
            }
            catch (Exception ex)
            {
                failed.Add($"{pathKey}: {ex.Message}");
                continue;
            }

            var preview = string.Join("\n", pageRows.Take(3).Select(r => r.Text));
            var meta = MetadataEngine.Inspect(docTitle, preview);
            // 扫描件不在应用内 OCR：没有文本层的页如实写进索引报告，提示先用外部工具转可搜索 PDF
            var missingTextPages = pageCount > textPageCount ? pageCount - textPageCount : 0;
            string? textLayerWarning = missingTextPages > 0
                ? (textPageCount == 0
                    ? "整本没有文本层（扫描件），未入库正文；请用 ABBYY 等工具转成可搜索 PDF 后重建索引"
                    : $"有 {missingTextPages} 页没有文本层，未入库正文；建议用 ABBYY 等工具转成可搜索 PDF 后重建索引")
                : null;
            var docWarning = string.Join("；", new[] { meta.WarningText, textLayerWarning }
                .Where(s => !string.IsNullOrWhiteSpace(s)));
            var sha = ComputeSha256(fi.FullName);
            long nowSecs = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            int mandFlag = meta.Status == StandardStatus.CurrentMandatoryGeneral || meta.IsFullTextMandatory ? 1 : 0;

            using var tx = conn.BeginTransaction();
            if (cachedDocs.TryGetValue(pathKey, out var existing))
            {
                DeleteDocById(conn, tx, existing.Id);
            }

            long docId;
            using (var insDoc = conn.CreateCommand())
            {
                insDoc.Transaction = tx;
                insDoc.CommandText = """
                    INSERT INTO reg_documents (
                        file_path, doc_title, standard_code, status, status_label,
                        is_full_text_mandatory, superseded_by, warning_text,
                        file_size, file_mtime, file_hash, source_format,
                        page_count, text_page_count, index_status, schema_version, indexed_at
                    ) VALUES ($fp, $dt, $sc, $st, $sl, $im, $sb, $wt, $sz, $mt, $fh, $sf, $pc, $tpc, $is, $sv, $ia);
                    SELECT last_insert_rowid();
                    """;
                insDoc.Parameters.AddWithValue("$fp", pathKey);
                insDoc.Parameters.AddWithValue("$dt", docTitle);
                insDoc.Parameters.AddWithValue("$sc", meta.StandardCode);
                insDoc.Parameters.AddWithValue("$st", MetadataEngine.StatusToDbString(meta.Status));
                insDoc.Parameters.AddWithValue("$sl", meta.StatusLabel);
                insDoc.Parameters.AddWithValue("$im", mandFlag);
                insDoc.Parameters.AddWithValue("$sb", (object?)meta.SupersededBy ?? DBNull.Value);
                insDoc.Parameters.AddWithValue("$wt", string.IsNullOrEmpty(docWarning) ? DBNull.Value : docWarning);
                insDoc.Parameters.AddWithValue("$sz", size);
                insDoc.Parameters.AddWithValue("$mt", mtime);
                insDoc.Parameters.AddWithValue("$fh", sha);
                insDoc.Parameters.AddWithValue("$sf", ext);
                insDoc.Parameters.AddWithValue("$pc", pageCount);
                insDoc.Parameters.AddWithValue("$tpc", textPageCount);
                insDoc.Parameters.AddWithValue("$is", indexStatus);
                insDoc.Parameters.AddWithValue("$sv", IndexSchemaVersion);
                insDoc.Parameters.AddWithValue("$ia", nowSecs);
                docId = (long)(insDoc.ExecuteScalar() ?? 0L);
            }

            using (var insPage = conn.CreateCommand())
            using (var insFts = conn.CreateCommand())
            {
                insPage.Transaction = tx;
                insFts.Transaction = tx;
                insPage.CommandText = """
                    INSERT INTO reg_pages (doc_id, page_no, clause_id, cite, row_std_name, row_std_no, row_validity, row_superseded_by, row_warning_text, explanation, is_mandatory, page_text)
                    VALUES ($di, $pn, $ci, $ct, $rsn, $rso, $rv, $rsb, $rwt, $ex, $im, $pt);
                    SELECT last_insert_rowid();
                    """;
                insFts.CommandText = "INSERT INTO reg_pages_fts (rowid, fts_tokens) VALUES ($id, $tok)";

                var pDi = insPage.Parameters.Add("$di", SqliteType.Integer);
                var pPn = insPage.Parameters.Add("$pn", SqliteType.Integer);
                var pCi = insPage.Parameters.Add("$ci", SqliteType.Text);
                var pCt = insPage.Parameters.Add("$ct", SqliteType.Text);
                var pRsn = insPage.Parameters.Add("$rsn", SqliteType.Text);
                var pRso = insPage.Parameters.Add("$rso", SqliteType.Text);
                var pRv = insPage.Parameters.Add("$rv", SqliteType.Text);
                var pRsb = insPage.Parameters.Add("$rsb", SqliteType.Text);
                var pRwt = insPage.Parameters.Add("$rwt", SqliteType.Text);
                var pEx = insPage.Parameters.Add("$ex", SqliteType.Text);
                var pIm = insPage.Parameters.Add("$im", SqliteType.Integer);
                var pPt = insPage.Parameters.Add("$pt", SqliteType.Text);

                var fId = insFts.Parameters.Add("$id", SqliteType.Integer);
                var fTok = insFts.Parameters.Add("$tok", SqliteType.Text);

                foreach (var row in pageRows)
                {
                    pDi.Value = docId;
                    pPn.Value = (long)row.PageNo;
                    pCi.Value = row.ClauseId;
                    pCt.Value = row.Cite;
                    pRsn.Value = row.RowStdName;
                    pRso.Value = row.RowStdNo;
                    pRv.Value = row.RowValidity;
                    pRsb.Value = row.RowSupersededBy;
                    pRwt.Value = row.RowWarningText;
                    pEx.Value = row.Explanation;
                    pIm.Value = (mandFlag == 1 || row.IsMandatory) ? 1 : 0;
                    pPt.Value = row.Text;
                    long pageId = (long)(insPage.ExecuteScalar() ?? 0L);

                    var effStd = string.IsNullOrEmpty(row.RowStdName) ? docTitle : row.RowStdName;
                    var effNo = string.IsNullOrEmpty(row.RowStdNo) ? meta.StandardCode : row.RowStdNo;
                    // 调用 C++ 原生 UTF-8 FTS 分词内核
                    string ftsTokens = NativeMethods.TokenizeForFts($"{effStd} {effNo} {row.ClauseId} {row.Text} {row.Explanation}");
                    fId.Value = pageId;
                    fTok.Value = ftsTokens;
                    insFts.ExecuteNonQuery();
                }
            }

            tx.Commit();
            addedOrUpdated++;
        }

        ReconcileSameStandardVersions(conn);

        return new SyncSummary(normRoot, diskFiles.Count, addedOrUpdated, skipped, removed, failed);
    }

    /// <summary>
    /// 扫描同一标准主号（如 GB 50016）的多个年份版本：
    /// 较旧年份自动标记为 superseded_version（旧版本，检索降权，currentOnly 时过滤，但保留供新旧对照）；
    /// 若较新年份被移除，旧年份自动恢复为其自身的基础效力状态。
    /// </summary>
    private static void ReconcileSameStandardVersions(SqliteConnection conn)
    {
        var docs = new List<(long Id, string Title, string Code, string Status, string? SupersededBy)>();
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = "SELECT id, doc_title, standard_code, status, superseded_by FROM reg_documents";
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                docs.Add((
                    reader.GetInt64(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.GetString(3),
                    reader.IsDBNull(4) ? null : reader.GetString(4)
                ));
            }
        }
        if (docs.Count == 0) return;

        var byFamily = new Dictionary<string, List<(long Id, string Title, string Code, string Status, string? SupersededBy, int Year)>>(StringComparer.OrdinalIgnoreCase);
        foreach (var d in docs)
        {
            var ver = MetadataEngine.TrySplitStandardVersion(d.Code, d.Title);
            if (ver is null) continue;
            if (!byFamily.TryGetValue(ver.Value.Family, out var list))
            {
                list = [];
                byFamily[ver.Value.Family] = list;
            }
            list.Add((d.Id, d.Title, d.Code, d.Status, d.SupersededBy, ver.Value.Year));
        }

        var updates = new List<(long Id, string Status, string Label, string? SupersededBy, string? Warning)>();
        var supersededIds = new HashSet<long>();

        foreach (var list in byFamily.Values)
        {
            int maxYear = list.Max(x => x.Year);
            if (list.All(x => x.Year == maxYear)) continue;

            var newest = list.First(x => x.Year == maxYear);
            var newestRef = !string.IsNullOrWhiteSpace(newest.Title) ? newest.Title : newest.Code;

            foreach (var item in list)
            {
                if (item.Year >= maxYear) continue;
                if (item.Status == "repealed") continue;
                supersededIds.Add(item.Id);

                var baseMeta = MetadataEngine.Inspect(item.Title, string.Empty);
                var combinedReplacer = string.IsNullOrWhiteSpace(baseMeta.SupersededBy) ||
                                       baseMeta.SupersededBy.Contains(newestRef, StringComparison.OrdinalIgnoreCase)
                    ? newestRef
                    : $"{newestRef}；{baseMeta.SupersededBy}";
                var warning = $"本地规范库中存在更新版本（{newestRef}），现行设计请以最新版本为准；本版本仅作新旧对照参考。";
                if (item.Status != "superseded_version" || item.SupersededBy != combinedReplacer)
                {
                    updates.Add((item.Id, "superseded_version", "旧版本(已有更新年版)", combinedReplacer, warning));
                }
            }
        }

        // 若此前被标为旧版本的文档，其更新版本已从目录中删除，则恢复基础状态
        foreach (var d in docs)
        {
            if (d.Status == "superseded_version" && !supersededIds.Contains(d.Id))
            {
                var restored = MetadataEngine.Inspect(d.Title, string.Empty);
                updates.Add((
                    d.Id,
                    MetadataEngine.StatusToDbString(restored.Status),
                    restored.StatusLabel,
                    restored.SupersededBy,
                    restored.WarningText
                ));
            }
        }

        if (updates.Count == 0) return;
        using var tx = conn.BeginTransaction();
        using var upd = conn.CreateCommand();
        upd.Transaction = tx;
        upd.CommandText = """
            UPDATE reg_documents
            SET status = $st, status_label = $sl, superseded_by = $sb, warning_text = $wt
            WHERE id = $id
            """;
        var pSt = upd.Parameters.Add("$st", SqliteType.Text);
        var pSl = upd.Parameters.Add("$sl", SqliteType.Text);
        var pSb = upd.Parameters.Add("$sb", SqliteType.Text);
        var pWt = upd.Parameters.Add("$wt", SqliteType.Text);
        var pId = upd.Parameters.Add("$id", SqliteType.Integer);
        foreach (var u in updates)
        {
            pSt.Value = u.Status;
            pSl.Value = u.Label;
            pSb.Value = (object?)u.SupersededBy ?? DBNull.Value;
            pWt.Value = (object?)u.Warning ?? DBNull.Value;
            pId.Value = u.Id;
            upd.ExecuteNonQuery();
        }
        tx.Commit();
    }

    internal static QueryResponse Query(
        SqliteConnection conn,
        string query,
        string? standard,
        bool currentOnly,
        bool mandatoryOnly,
        int limit
    )
    {
        var sw = Stopwatch.StartNew();
        int indexedDocs = CountScalar(conn, "SELECT COUNT(*) FROM reg_documents");
        int indexedPages = CountScalar(conn, "SELECT COUNT(*) FROM reg_pages");

        var rawQ = (query ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(rawQ) || indexedPages == 0)
        {
            return new QueryResponse(indexedDocs, indexedPages, 0, sw.Elapsed.TotalMilliseconds, []);
        }

        var wholeClause = DetectClauseNumber(rawQ);
        var (positive, negative) = wholeClause is not null
            ? (new List<string> { rawQ }, new List<string>())
            : ParseQuery(rawQ);

        if (positive.Count == 0)
        {
            return new QueryResponse(indexedDocs, indexedPages, 0, sw.Elapsed.TotalMilliseconds, []);
        }

        var ftsTerms = new List<string>();
        var termGroups = new List<(string? ClauseAnchor, List<string> Variants)>();

        foreach (var term in positive)
        {
            var cid = DetectClauseNumber(term);
            if (cid is not null)
            {
                ftsTerms.Add($"\"{cid.Replace("\"", "")}\"");
                termGroups.Add((cid, [cid]));
            }
            else
            {
                var variants = UnitExpander.Expand(term);
                var ftsParts = NativeMethods.TokenizeForFts(term);
                foreach (var tok in ftsParts.Split(' ', StringSplitOptions.RemoveEmptyEntries))
                {
                    ftsTerms.Add($"\"{tok.Replace("\"", "")}\"");
                }
                termGroups.Add((null, variants));
            }
        }

        var negGroups = negative.Select(UnitExpander.Expand).ToList();
        var matchExpr = string.Join(" OR ", ftsTerms.Distinct().Take(24));
        if (string.IsNullOrWhiteSpace(matchExpr))
        {
            return new QueryResponse(indexedDocs, indexedPages, 0, sw.Elapsed.TotalMilliseconds, []);
        }

        var whereParts = new List<string> { "reg_pages_fts MATCH $match" };
        using var cmd = conn.CreateCommand();
        cmd.Parameters.AddWithValue("$match", matchExpr);

        if (!string.IsNullOrWhiteSpace(standard))
        {
            var escaped = "%" + standard.Trim().Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            cmd.Parameters.AddWithValue("$std", escaped);
            whereParts.Add("(d.doc_title LIKE $std ESCAPE '\\' OR d.standard_code LIKE $std ESCAPE '\\' OR p.row_std_name LIKE $std ESCAPE '\\' OR p.row_std_no LIKE $std ESCAPE '\\')");
        }
        if (currentOnly)
        {
            // 行级语料的效力态（如「被替代」「失效」）同样是现行性依据，
            // 只过滤文档级状态会把明确标注被替代的条文当成现行条返回
            whereParts.Add("(d.status NOT IN ('repealed', 'superseded_version') AND p.row_validity NOT LIKE '%废止%' AND p.row_validity NOT LIKE '%失效%' AND p.row_validity NOT LIKE '%旧版本%' AND p.row_validity NOT LIKE '%替代%')");
        }
        if (mandatoryOnly)
        {
            whereParts.Add("(p.is_mandatory = 1 OR d.is_full_text_mandatory = 1)");
        }

        cmd.CommandText = $"""
            SELECT d.doc_title, d.standard_code, d.status, d.status_label,
                   d.superseded_by, d.warning_text, d.file_path,
                   p.page_no, p.clause_id, p.cite, p.row_std_name, p.row_std_no, p.row_validity,
                   p.row_superseded_by, p.row_warning_text,
                   p.explanation, p.is_mandatory, p.page_text,
                   bm25(reg_pages_fts) AS rank_score
            FROM reg_pages_fts f
            JOIN reg_pages p ON p.id = f.rowid
            JOIN reg_documents d ON d.id = p.doc_id
            WHERE {string.Join(" AND ", whereParts)}
            ORDER BY rank_score ASC
            LIMIT 240
            """;

        var hits = new List<SearchHitChunk>();
        var lowerRaw = rawQ.ToLowerInvariant();

        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            var docTitle = reader.GetString(0);
            var docStdCode = reader.GetString(1);
            var docStatusStr = reader.GetString(2);
            var docStatusLabel = reader.GetString(3);
            var docSupersededBy = reader.IsDBNull(4) ? null : reader.GetString(4);
            var docWarningText = reader.IsDBNull(5) ? null : reader.GetString(5);
            var filePath = reader.GetString(6);
            var pageNo = (uint)Math.Max(1, reader.GetInt64(7));
            var clauseId = reader.GetString(8);
            var rowCite = reader.GetString(9);
            var rowStdName = reader.GetString(10);
            var rowStdNo = reader.GetString(11);
            var rowValidity = reader.GetString(12);
            var rowSupersededBy = reader.GetString(13);
            var rowWarningText = reader.GetString(14);
            var explanation = reader.GetString(15);
            var isMandatory = reader.GetInt64(16) != 0;
            var pageText = reader.GetString(17);
            var bm25Val = reader.IsDBNull(18) ? 0.0 : reader.GetDouble(18);

            var effTitle = string.IsNullOrEmpty(rowStdName) ? docTitle : rowStdName;
            var effCode = string.IsNullOrEmpty(rowStdNo) ? docStdCode : rowStdNo;
            StandardStatus effStatus;
            string effLabel;
            string? effSuperseded;
            string? effWarning;

            if (docStatusStr == "superseded_version" && string.IsNullOrEmpty(rowStdNo))
            {
                effStatus = StandardStatus.SupersededByNewerEdition;
                effLabel = docStatusLabel;
                effSuperseded = docSupersededBy;
                effWarning = docWarningText;
            }
            else
            {
                // 行级语料自带的效力态优先：JSON 语料明确给出的 validityStatus / supersededBy /
                // warningText 不能被按页面的启发式 Inspect 覆写；启发式只填补缺失字段
                bool hasRowValidity = !string.IsNullOrEmpty(rowValidity);
                var rm = !hasRowValidity && !string.IsNullOrEmpty(effCode) && effCode != effTitle
                    ? MetadataEngine.Inspect($"{effCode} {effTitle}", pageText)
                    : null;
                var rowStatus = hasRowValidity ? StatusFromRowValidity(rowValidity) : null;
                effStatus = rowStatus ?? rm?.Status ?? MetadataEngine.StatusFromDbString(docStatusStr);
                effLabel = hasRowValidity ? rowValidity : rm?.StatusLabel ?? docStatusLabel;
                effSuperseded = !string.IsNullOrEmpty(rowSupersededBy)
                    ? rowSupersededBy
                    : rm?.SupersededBy ?? docSupersededBy;
                effWarning = !string.IsNullOrEmpty(rowWarningText)
                    ? rowWarningText
                    : rm?.WarningText ?? docWarningText;
            }

            var lowerHay = $"{effTitle} {effCode} {pageText} {explanation}".ToLowerInvariant();
            if (negGroups.Any(vs => vs.Any(v => lowerHay.Contains(v.ToLowerInvariant(), StringComparison.Ordinal))))
            {
                continue;
            }

            int matchedGroups = 0;
            long score = 0;
            foreach (var (clauseAnchor, variants) in termGroups)
            {
                bool hitGroup = false;
                foreach (var v in variants)
                {
                    var lv = v.ToLowerInvariant();
                    int pos = lowerHay.IndexOf(lv, StringComparison.Ordinal);
                    if (pos < 0) continue;

                    if (clauseAnchor is not null)
                    {
                        if (NativeMethods.ClauseBoundaryOk(lowerHay, pos, lv.Length))
                        {
                            hitGroup = true;
                            score += 45;
                            bool lineHead = pos < 6 || lowerHay.AsSpan(Math.Max(0, pos - 3), Math.Min(3, pos)).Contains('\n');
                            if (lineHead || clauseId == clauseAnchor) score += 25;
                        }
                    }
                    else
                    {
                        hitGroup = true;
                        score += v.Length >= 3 ? 12 : 6;
                    }
                    if (hitGroup) break;
                }
                if (hitGroup) matchedGroups++;
            }

            if (matchedGroups == 0) continue;
            if (matchedGroups == termGroups.Count) score += 35;
            if (lowerHay.Contains(lowerRaw, StringComparison.Ordinal)) score += 30;
            score += MetadataEngine.RankWeight(effStatus);
            score += (long)Math.Round(-bm25Val * 2.0);
            if (isMandatory) score += 8;

            string snippetText = pageText;
            if (pageText.Length > 1200)
            {
                var lowerPage = pageText.ToLowerInvariant();
                int firstPos = -1;
                foreach (var (_, vs) in termGroups)
                {
                    foreach (var v in vs)
                    {
                        int p = lowerPage.IndexOf(v.ToLowerInvariant(), StringComparison.Ordinal);
                        if (p >= 0) { firstPos = p; break; }
                    }
                    if (firstPos >= 0) break;
                }
                int start = firstPos >= 0 ? Math.Max(0, firstPos - 180) : 0;
                int takeLen = Math.Min(1100, pageText.Length - start);
                snippetText = pageText.Substring(start, takeLen);
            }

            var citeStr = string.IsNullOrEmpty(rowCite)
                ? $"{effCode} 第{pageNo}页 ({clauseId})"
                : rowCite;

            hits.Add(new SearchHitChunk(
                citeStr,
                effTitle,
                effCode,
                clauseId,
                pageNo,
                snippetText,
                string.IsNullOrWhiteSpace(explanation) ? null : explanation,
                effLabel,
                effSuperseded,
                effWarning,
                isMandatory,
                filePath,
                score
            ));
        }

        hits.Sort((a, b) =>
        {
            int c = b.Score.CompareTo(a.Score);
            return c != 0 ? c : a.PageNo.CompareTo(b.PageNo);
        });

        int totalHits = hits.Count;
        int capped = limit <= 0 ? 8 : Math.Min(limit, 30);
        if (hits.Count > capped) hits = hits.Take(capped).ToList();

        return new QueryResponse(indexedDocs, indexedPages, totalHits, sw.Elapsed.TotalMilliseconds, hits);
    }

    internal static StatsResponse GetStats(SqliteConnection conn)
    {
        int docs = CountScalar(conn, "SELECT COUNT(*) FROM reg_documents");
        int pages = CountScalar(conn, "SELECT COALESCE(SUM(page_count), 0) FROM reg_documents");
        int scanned = CountScalar(conn, "SELECT COUNT(*) FROM reg_documents WHERE index_status IN ('scanned', 'partial')");
        var samples = new List<string>();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT doc_title FROM reg_documents ORDER BY id DESC LIMIT 12";
        using var r = cmd.ExecuteReader();
        while (r.Read()) samples.Add(r.GetString(0));
        return new StatsResponse(docs, pages, scanned, samples);
    }

    internal static DocumentListResponse ListDocuments(SqliteConnection conn)
    {
        var list = new List<DocumentListRow>();
        using var cmd = conn.CreateCommand();
        cmd.CommandText =
            "SELECT file_path, doc_title, standard_code, status, status_label, page_count, index_status, file_size, file_mtime, warning_text " +
            "FROM reg_documents ORDER BY doc_title COLLATE NOCASE, id";
        using var r = cmd.ExecuteReader();
        while (r.Read())
        {
            list.Add(new DocumentListRow(
                r.GetString(0),
                r.GetString(1),
                r.GetString(2),
                r.GetString(3),
                r.GetString(4),
                r.GetInt32(5),
                r.GetString(6),
                r.GetInt64(7),
                r.GetInt64(8),
                r.IsDBNull(9) ? null : r.GetString(9)
            ));
        }
        return new DocumentListResponse(list);
    }

    /// <summary>按 cite 取同文档相邻条文：先精确定位，再按 page_no/id 取前后各 radius 条。</summary>
    internal static NeighborsResponse Neighbors(SqliteConnection conn, string cite, int radius)
    {
        radius = Math.Clamp(radius, 0, 10);
        var raw = (cite ?? string.Empty).Trim();
        var normalized = raw.Replace(" ", string.Empty).Replace("第", string.Empty).Replace("条", string.Empty);
        long docId = 0;
        long rowId = 0;
        using (var find = conn.CreateCommand())
        {
            find.CommandText =
                "SELECT id, doc_id FROM reg_pages WHERE cite = $cite " +
                "OR REPLACE(REPLACE(REPLACE(cite, ' ', ''), '第', ''), '条', '') = $norm LIMIT 1";
            find.Parameters.AddWithValue("$cite", raw);
            find.Parameters.AddWithValue("$norm", normalized);
            using var fr = find.ExecuteReader();
            if (!fr.Read()) return new NeighborsResponse(false, raw, "", "", []);
            rowId = fr.GetInt64(0);
            docId = fr.GetInt64(1);
        }

        string standardNo = "";
        string standardName = "";
        using (var doc = conn.CreateCommand())
        {
            doc.CommandText = "SELECT standard_code, doc_title FROM reg_documents WHERE id = $id";
            doc.Parameters.AddWithValue("$id", docId);
            using var dr = doc.ExecuteReader();
            if (dr.Read())
            {
                standardNo = dr.IsDBNull(0) ? "" : dr.GetString(0);
                standardName = dr.IsDBNull(1) ? "" : dr.GetString(1);
            }
        }

        var rows = new List<(long Id, SearchHitChunk Chunk)>();
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText =
                "SELECT p.id, p.cite, d.doc_title, p.row_std_name, p.row_std_no, p.clause_id, p.page_no, p.page_text, " +
                "p.explanation, p.row_validity, d.superseded_by, d.warning_text, p.is_mandatory, d.file_path " +
                "FROM reg_pages p JOIN reg_documents d ON d.id = p.doc_id " +
                "WHERE p.doc_id = $doc ORDER BY p.page_no, p.id";
            cmd.Parameters.AddWithValue("$doc", docId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var rowStdName = r.IsDBNull(3) ? "" : r.GetString(3);
                var rowStdNo = r.IsDBNull(4) ? "" : r.GetString(4);
                rows.Add((r.GetInt64(0), new SearchHitChunk(
                    Cite: r.IsDBNull(1) ? "" : r.GetString(1),
                    StandardName: string.IsNullOrEmpty(rowStdName) ? (r.IsDBNull(2) ? "" : r.GetString(2)) : rowStdName,
                    StandardNo: string.IsNullOrEmpty(rowStdNo) ? standardNo : rowStdNo,
                    ClauseId: r.IsDBNull(5) ? "" : r.GetString(5),
                    PageNo: (uint)r.GetInt32(6),
                    Text: r.IsDBNull(7) ? "" : r.GetString(7),
                    Explanation: r.IsDBNull(8) ? null : r.GetString(8),
                    ValidityStatus: r.IsDBNull(9) ? "" : r.GetString(9),
                    SupersededBy: r.IsDBNull(10) ? null : r.GetString(10),
                    WarningText: r.IsDBNull(11) ? null : r.GetString(11),
                    IsMandatory: r.GetInt64(12) != 0,
                    SourceFile: r.IsDBNull(13) ? "" : r.GetString(13),
                    Score: 0
                )));
            }
        }

        var index = rows.FindIndex((row) => row.Id == rowId);
        if (index < 0) return new NeighborsResponse(false, raw, standardNo, standardName, []);
        var from = Math.Max(0, index - radius);
        var to = Math.Min(rows.Count - 1, index + radius);
        var chunks = rows.GetRange(from, to - from + 1).Select((row) => row.Chunk).ToList();
        return new NeighborsResponse(true, raw, standardNo, standardName, chunks);
    }

    private static void DeleteDocById(SqliteConnection conn, SqliteTransaction tx, long docId)
    {
        using (var delFts = conn.CreateCommand())
        {
            delFts.Transaction = tx;
            delFts.CommandText = "DELETE FROM reg_pages_fts WHERE rowid IN (SELECT id FROM reg_pages WHERE doc_id = $id)";
            delFts.Parameters.AddWithValue("$id", docId);
            delFts.ExecuteNonQuery();
        }
        using (var delDoc = conn.CreateCommand())
        {
            delDoc.Transaction = tx;
            delDoc.CommandText = "DELETE FROM reg_documents WHERE id = $id";
            delDoc.Parameters.AddWithValue("$id", docId);
            delDoc.ExecuteNonQuery();
        }
    }

    private static IEnumerable<FileInfo> EnumerateRegFiles(string root)
    {
        var stack = new Stack<DirectoryInfo>();
        stack.Push(new DirectoryInfo(root));
        while (stack.Count > 0)
        {
            var dir = stack.Pop();
            IEnumerable<FileSystemInfo> entries;
            try { entries = dir.EnumerateFileSystemInfos(); }
            catch { continue; }
            foreach (var item in entries)
            {
                if (item.Name.StartsWith('.')) continue;
                if (item is DirectoryInfo sub) stack.Push(sub);
                else if (item is FileInfo fi)
                {
                    var ext = fi.Extension.ToLowerInvariant();
                    if (ext is ".pdf" or ".md" or ".txt" or ".json" or ".docx" or ".html" or ".htm") yield return fi;
                }
            }
        }
    }

    private static string SanitizeLines(string raw) =>
        string.Join("\n", raw.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0));

    private static void DedupeRepeatedMargins(List<(uint PageNo, string Text)> pages)
    {
        if (pages.Count < 8) return;
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var (_, txt) in pages)
        {
            var lines = txt.Split('\n');
            if (lines.Length < 6) continue;
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var edge in new[] { lines[0].Trim(), lines[^1].Trim() })
            {
                if (edge.Length <= 48 && seen.Add(edge))
                {
                    counts[edge] = counts.GetValueOrDefault(edge) + 1;
                }
            }
        }
        int threshold = Math.Max(5, (int)Math.Ceiling(pages.Count * 0.3));
        var noisy = counts.Where(kv => kv.Value >= threshold).Select(kv => kv.Key).ToHashSet(StringComparer.Ordinal);
        if (noisy.Count == 0) return;

        for (int i = 0; i < pages.Count; i++)
        {
            var lines = pages[i].Text.Split('\n');
            if (lines.Length < 6) continue;
            var kept = string.Join("\n", lines.Where(l => !noisy.Contains(l.Trim())));
            pages[i] = (pages[i].PageNo, kept);
        }
    }

    private static List<ParsedPageRow> ExtractMarkdownOrText(string filePath)
    {
        var raw = File.ReadAllText(filePath, Encoding.UTF8);
        return ChunkPlainText(raw);
    }

    /// <summary>
    /// .html / .htm：保留段落与表格行（td/th 用「：」连接，行末分段），
    /// 与 docx 的「表头：值」口径一致，再交给 ChunkPlainText 按条文切块。
    /// </summary>
    private static List<ParsedPageRow> ExtractHtmlChunks(string filePath)
    {
        var raw = File.ReadAllText(filePath, Encoding.UTF8);
        return ChunkPlainText(HtmlToText(raw));
    }

    private static string StripInlineHtml(string html) =>
        Regex.Replace(
            System.Net.WebUtility.HtmlDecode(Regex.Replace(html, "<[^>]+>", " ")),
            @"\s+", " ").Trim();

    /// <summary>HTML 表格 → 「表头：值；…」文本：首行 th 作表头，后续行按列名展开。</summary>
    private static string TableToText(string inner)
    {
        var rows = new List<(bool Header, List<string> Cells)>();
        foreach (Match row in Regex.Matches(inner, @"<tr\b[^>]*>(.*?)</tr>",
                     RegexOptions.Singleline | RegexOptions.IgnoreCase))
        {
            var cells = new List<(bool Th, string Text)>();
            foreach (Match cell in Regex.Matches(row.Groups[1].Value, @"<(t[dh])\b[^>]*>(.*?)</\1>",
                         RegexOptions.Singleline | RegexOptions.IgnoreCase))
            {
                cells.Add((
                    cell.Groups[1].Value.Equals("th", StringComparison.OrdinalIgnoreCase),
                    StripInlineHtml(cell.Groups[2].Value)));
            }
            if (cells.Count > 0) rows.Add((cells.All(c => c.Th), cells.Select(c => c.Text).ToList()));
        }
        if (rows.Count == 0) return inner;
        var headers = rows[0].Header ? rows[0].Cells : new List<string>();
        var lines = new List<string>();
        for (int r = rows[0].Header ? 1 : 0; r < rows.Count; r++)
        {
            var parts = new List<string>();
            for (int i = 0; i < rows[r].Cells.Count; i++)
            {
                var cell = rows[r].Cells[i];
                if (string.IsNullOrEmpty(cell)) continue;
                parts.Add(i < headers.Count && !string.IsNullOrEmpty(headers[i])
                    ? $"{headers[i]}：{cell}"
                    : cell);
            }
            if (parts.Count > 0) lines.Add(string.Join("；", parts));
        }
        return "\n\n" + string.Join("\n\n", lines) + "\n\n";
    }

    private static string HtmlToText(string html)
    {
        if (string.IsNullOrWhiteSpace(html)) return string.Empty;
        var text = Regex.Replace(html, @"<!--.*?-->", " ", RegexOptions.Singleline);
        text = Regex.Replace(text, @"<(script|style|noscript|svg|head)[^>]*>.*?</\1>", " ",
            RegexOptions.Singleline | RegexOptions.IgnoreCase);
        // 表格按「表头：值」展开；畸形表格再走下面的通用单元格分隔
        text = Regex.Replace(text, @"<table\b[^>]*>(.*?)</table>",
            m => TableToText(m.Groups[1].Value), RegexOptions.Singleline | RegexOptions.IgnoreCase);
        // 表格单元格：同一行用「：」连接，行末分段
        text = Regex.Replace(text, @"</t[dh]\s*>", "：", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"</tr\s*>", "\n\n", RegexOptions.IgnoreCase);
        // 块级元素结束 → 段落分隔
        text = Regex.Replace(text,
            @"</(p|div|section|article|li|ul|ol|table|thead|tbody|h[1-6]|blockquote|pre|dl|dt|dd)\s*>",
            "\n\n", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"<br\s*/?>", "\n", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"<[^>]+>", " ");
        text = System.Net.WebUtility.HtmlDecode(text);
        text = text.Replace(' ', ' ').Replace('　', ' ');
        text = Regex.Replace(text, @"[ \t]*：\s*", "：");
        text = Regex.Replace(text, @"[ \t\f\v]+", " ");
        text = Regex.Replace(text, @" *\n *", "\n");
        text = Regex.Replace(text, @"：\n", "\n");
        text = Regex.Replace(text, @"\n{3,}", "\n\n");
        return text.Trim();
    }

    /// <summary>
    /// 纯文本切块：按条文号边界切分，一条一块——绝不按字数切片、绝不跨条合并。
    /// 规范的原子单位是条：条件与结论、例外与表注一旦被字数切口拆开，检索命中的就是半条假规则。
    /// 条内的款、项、表格展开文本、表注都归入宿主条，多长都不切；条号认不出的前置内容
    /// （前言、章标题等）单独成 P 块，不与条文混合。「条文说明」分界之后出现的同号条文，
    /// 并入对应正文条的 Explanation，不再另成一块。Markdown / txt 与 docx、html 共用这一套。
    /// </summary>
    private static List<ParsedPageRow> ChunkPlainText(string raw)
    {
        // 流式来源预分割：条号不在段首、只以行首出现或紧跟上一条句末（。；）时，先人为断段，
        // 否则整页一段的文本会被并成一整块。条号后紧跟「条」的多是引用（如「3.2.7条的规定」），不断。
        raw = Regex.Replace(raw, @"(?m)^[ \t]*(?=(?:第\s*)?\d{1,3}(?:\s*\.\s*\d{1,3}){2,}[A-Za-z]?(?![\d条]))", "\n\n");
        raw = Regex.Replace(raw, @"(?<=[。；])\s*(?=(?:第\s*)?\d{1,3}(?:\s*\.\s*\d{1,3}){2,}[A-Za-z]?(?![\d条]))", "\n\n");

        var rows = new List<ParsedPageRow>();
        var bodyRowByClause = new Dictionary<string, int>();
        uint secNo = 1;
        var buf = new StringBuilder();
        string? curId = null;
        var inExplanation = false;
        var pendingHeading = "";

        void Flush()
        {
            var s = buf.ToString().Trim();
            buf.Clear();
            if (s.Length == 0) { curId = null; return; }
            if (inExplanation && curId is not null && bodyRowByClause.TryGetValue(curId, out var idx))
            {
                // 条文说明并入正文条的 Explanation，不另成块、不参与强条判定
                var old = rows[idx];
                var exp = old.Explanation.Length > 0 ? old.Explanation + "\n\n" + s : s;
                rows[idx] = old with { Explanation = exp };
            }
            else
            {
                rows.Add(new ParsedPageRow(secNo, curId ?? $"P{secNo}", "", "", "", "", "", "", "", IsMandatoryText(s), s));
                if (curId is not null && !inExplanation)
                    bodyRowByClause[curId] = rows.Count - 1;
            }
            secNo++;
            curId = null;
        }

        foreach (var para in raw.Split(["\r\n\r\n", "\n\n"], StringSplitOptions.None))
        {
            var t = para.Trim();
            if (t.Length == 0) continue;

            // 「条文说明」分界：其后同号条文并入正文条的 Explanation
            var compact = Regex.Replace(t, @"\s+", "");
            if (!inExplanation && t.Length <= 12 && compact.StartsWith("条文说明"))
            {
                Flush();
                inExplanation = true;
                continue;
            }

            // 章标题 / 附录标题：自成一块，不粘上一条、也不并入下一条
            if (t.Length <= 30 && ChapterHeadingRegex().IsMatch(t))
            {
                Flush();
                buf.Append(t);
                Flush();
                continue;
            }

            // HTML 的 h 标签常把「5.2.1」单独成段：短条号先暂存，拼到下一段正文，避免条号丢失
            if (t.Length < 12 && ClauseHeadingRegex().IsMatch(t))
            {
                pendingHeading = t;
                continue;
            }
            if (t.Length < 12) continue;

            string? startId = null;
            if (pendingHeading.Length > 0)
            {
                var hm = ClauseLineRegex().Match(pendingHeading);
                if (hm.Success) startId = NormClauseId(hm.Groups[1].Value);
                t = $"{pendingHeading} {t}";
                pendingHeading = "";
            }
            else
            {
                var m = ClauseLineRegex().Match(t);
                if (m.Success) startId = NormClauseId(m.Groups[1].Value);
                else
                {
                    var am = AppendixClauseRegex().Match(t);
                    if (am.Success) startId = am.Groups[1].Value;
                }
            }
            if (startId is not null)
            {
                Flush();
                curId = startId;
            }
            if (buf.Length > 0) buf.Append("\n\n");
            buf.Append(t);
        }

        // 文档以单独成段的条号结尾时，暂存的条号不能丢
        if (pendingHeading.Length > 0)
        {
            Flush();
            var hm = ClauseLineRegex().Match(pendingHeading);
            curId = hm.Success ? NormClauseId(hm.Groups[1].Value) : null;
            buf.Append(pendingHeading);
        }
        Flush();

        return rows;
    }

    /// <summary>
    /// .docx 提取：段落保留原文；表格按「表头：值」展开成文本，让限值表也能被检索命中。
    /// 只读 word/document.xml，不依赖 Word / LibreOffice。
    /// </summary>
    private static List<ParsedPageRow> ExtractDocxChunks(string filePath)
    {
        using var zip = System.IO.Compression.ZipFile.OpenRead(filePath);
        var entry = zip.GetEntry("word/document.xml")
            ?? throw new InvalidDataException("docx 缺少 word/document.xml");
        using var stream = entry.Open();
        var doc = System.Xml.Linq.XDocument.Load(stream);
        System.Xml.Linq.XNamespace w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        var body = doc.Root?.Element(w + "body");
        if (body is null) return [];

        var numbering = DocxNumbering.Load(zip, w);
        var fieldDepth = 0;
        var tocDepth = 0;
        var sb = new StringBuilder();
        void Walk(System.Xml.Linq.XElement node)
        {
            foreach (var child in node.Elements())
            {
                if (child.Name == w + "p")
                {
                    // 字段状态跟踪：目录（TOC 字段）内的段落不还原编号——目录条目带上条号会冒充正文条文；
                    // 按字段嵌套深度判断，目录条目内的 PAGEREF 子字段结束不会提前解除
                    foreach (var d in child.Descendants())
                    {
                        if (d.Name == w + "fldChar")
                        {
                            var ft = (string?)d.Attribute(w + "fldCharType");
                            if (ft == "begin") fieldDepth++;
                            else if (ft == "end")
                            {
                                fieldDepth--;
                                if (tocDepth > fieldDepth) tocDepth = 0;
                            }
                        }
                        else if (d.Name == w + "instrText" && tocDepth == 0 && d.Value.Contains("TOC"))
                        {
                            tocDepth = Math.Max(fieldDepth, 1);
                        }
                    }
                    var text = ParagraphText(child, w);
                    if (text.Length > 0)
                    {
                        if (tocDepth == 0 && numbering is not null)
                            text = numbering.ApplyLabel(child, w, text);
                        sb.Append(text).Append("\n\n");
                    }
                }
                else if (child.Name == w + "tbl")
                {
                    AppendTableText(child, w, sb);
                }
                else if (child.Name == w + "sdt" || child.Name == w + "sdtContent")
                {
                    Walk(child);
                }
            }
        }
        Walk(body);
        return ChunkPlainText(sb.ToString());
    }

    /// <summary>
    /// docx 自动编号还原：ABBYY 等导出常把条号放在 Word 列表编号（numbering.xml）里，段落文本
    /// 本身没有条号、甚至只剩「.0.1」这样的残段——条号被拆成「编号给首位 + 文本带其余」。
    /// 不还原就认不出条界、切不了块。只处理十进制编号；目录字段内的段落由调用方跳过。
    /// </summary>
    private sealed class DocxNumbering
    {
        private readonly Dictionary<int, int> _numToAbs = new();
        private readonly Dictionary<int, Dictionary<int, (string Text, int Start, string Fmt)>> _levels = new();
        private readonly Dictionary<int, Dictionary<int, int>> _counters = new();

        public static DocxNumbering? Load(System.IO.Compression.ZipArchive zip, System.Xml.Linq.XNamespace w)
        {
            var entry = zip.GetEntry("word/numbering.xml");
            if (entry is null) return null;
            using var stream = entry.Open();
            var doc = System.Xml.Linq.XDocument.Load(stream);
            var root = doc.Root;
            if (root is null) return null;
            var result = new DocxNumbering();
            foreach (var num in root.Elements(w + "num"))
            {
                if (!int.TryParse((string?)num.Attribute(w + "numId"), out var numId)) continue;
                var absRaw = num.Element(w + "abstractNumId")?.Attribute(w + "val")?.Value;
                if (int.TryParse(absRaw, out var absId)) result._numToAbs[numId] = absId;
            }
            foreach (var abs in root.Elements(w + "abstractNum"))
            {
                if (!int.TryParse((string?)abs.Attribute(w + "abstractNumId"), out var absId)) continue;
                var lv = new Dictionary<int, (string Text, int Start, string Fmt)>();
                foreach (var lvl in abs.Elements(w + "lvl"))
                {
                    if (!int.TryParse((string?)lvl.Attribute(w + "ilvl"), out var ilvl)) continue;
                    var text = lvl.Element(w + "lvlText")?.Attribute(w + "val")?.Value ?? "";
                    var startRaw = lvl.Element(w + "start")?.Attribute(w + "val")?.Value;
                    var fmt = lvl.Element(w + "numFmt")?.Attribute(w + "val")?.Value ?? "decimal";
                    lv[ilvl] = (text, int.TryParse(startRaw, out var s) ? s : 1, fmt);
                }
                result._levels[absId] = lv;
            }
            return result._numToAbs.Count > 0 ? result : null;
        }

        /// <summary>给带自动编号的段落拼上编号文本；无编号 / 非十进制 / 认不出时返回原文。</summary>
        public string ApplyLabel(System.Xml.Linq.XElement para, System.Xml.Linq.XNamespace w, string text)
        {
            var numPr = para.Element(w + "pPr")?.Element(w + "numPr");
            if (numPr is null) return text;
            if (!int.TryParse((string?)numPr.Element(w + "numId")?.Attribute(w + "val"), out var numId) || numId == 0)
                return text;
            var ilvlRaw = (string?)numPr.Element(w + "ilvl")?.Attribute(w + "val");
            var ilvl = int.TryParse(ilvlRaw, out var il) ? il : 0;
            if (!_numToAbs.TryGetValue(numId, out var absId) || !_levels.TryGetValue(absId, out var lv)) return text;
            if (!lv.TryGetValue(ilvl, out var level) || level.Fmt != "decimal" || level.Text.Length == 0) return text;
            if (!_counters.TryGetValue(numId, out var counters))
            {
                counters = new Dictionary<int, int>();
                _counters[numId] = counters;
            }
            counters[ilvl] = (counters.TryGetValue(ilvl, out var cur) ? cur : level.Start - 1) + 1;
            foreach (var k in counters.Keys.Where(k => k > ilvl).ToList()) counters.Remove(k);
            var label = Regex.Replace(level.Text, @"%(\d+)", m =>
            {
                var k = int.Parse(m.Groups[1].Value) - 1;
                if (counters.TryGetValue(k, out var v)) return v.ToString();
                return lv.TryGetValue(k, out var lk) ? lk.Start.ToString() : "1";
            });
            // 条号被拆开时（编号「1」+ 文本「.0.1…」）直接拼合，拼出完整条号
            if (text.StartsWith('.')) return label + text;
            return text.StartsWith(label) ? text : label + " " + text;
        }
    }

    private static string ParagraphText(System.Xml.Linq.XElement para, System.Xml.Linq.XNamespace w)
    {
        var sb = new StringBuilder();
        foreach (var node in para.Descendants())
        {
            if (node.Name == w + "t") sb.Append(node.Value);
            else if (node.Name == w + "tab") sb.Append('\t');
            else if (node.Name == w + "br") sb.Append('\n');
        }
        return sb.ToString().Trim();
    }

    private static void AppendTableText(System.Xml.Linq.XElement table, System.Xml.Linq.XNamespace w, StringBuilder sb)
    {
        var rows = new List<List<(int Index, string Text)>>();
        foreach (var tr in table.Descendants(w + "tr"))
        {
            var cells = new List<(int Index, string Text)>();
            int cellIndex = 0;
            foreach (var tc in tr.Elements(w + "tc"))
            {
                int index = cellIndex++;
                // 纵向合并的续格（vMerge 非 restart）跳过，列下标仍保留
                var vMerge = tc.Element(w + "tcPr")?.Element(w + "vMerge");
                if (vMerge is not null && (string?)vMerge.Attribute(w + "val") != "restart") continue;
                var parts = tc.Descendants(w + "p")
                    .Select(p => ParagraphText(p, w))
                    .Where(t => t.Length > 0);
                cells.Add((index, string.Join(" ", parts).Trim()));
            }
            if (cells.Any(c => c.Text.Length > 0)) rows.Add(cells);
        }
        if (rows.Count == 0) return;
        var headers = rows[0];
        string HeaderOf(int index) => headers.FirstOrDefault(c => c.Index == index).Text ?? string.Empty;
        for (int r = 1; r < rows.Count; r++)
        {
            var parts = new List<string>();
            foreach (var cell in rows[r])
            {
                if (cell.Text.Length == 0) continue;
                var header = HeaderOf(cell.Index);
                parts.Add(header.Length > 0 ? $"{header}：{cell.Text}" : cell.Text);
            }
            if (parts.Count > 0) sb.Append(string.Join("；", parts)).Append('\n');
        }
        sb.Append('\n');
    }

    private static List<ParsedPageRow> ExtractJsonChunks(string filePath, string fallbackTitle)
    {
        var raw = File.ReadAllText(filePath, Encoding.UTF8);
        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;

        JsonElement arrEl;
        if (root.ValueKind == JsonValueKind.Array) arrEl = root;
        else if (root.TryGetProperty("citations", out var c) && c.ValueKind == JsonValueKind.Array) arrEl = c;
        else if (root.TryGetProperty("chunks", out var ch) && ch.ValueKind == JsonValueKind.Array) arrEl = ch;
        else return [];

        static string GetStr(JsonElement obj, params string[] keys)
        {
            foreach (var k in keys)
            {
                if (obj.TryGetProperty(k, out var val) && val.ValueKind == JsonValueKind.String)
                {
                    var s = val.GetString()?.Trim();
                    if (!string.IsNullOrEmpty(s)) return s;
                }
            }
            return string.Empty;
        }

        var rows = new List<ParsedPageRow>();
        uint idx = 0;
        foreach (var item in arrEl.EnumerateArray())
        {
            idx++;
            if (item.ValueKind != JsonValueKind.Object) continue;
            var text = GetStr(item, "text", "content");
            if (string.IsNullOrEmpty(text)) continue;

            var rsn = GetStr(item, "standardName", "guifanName");
            if (string.IsNullOrEmpty(rsn)) rsn = fallbackTitle;
            var rso = GetStr(item, "standardNo");
            var cid = GetStr(item, "clauseId");
            if (string.IsNullOrEmpty(cid)) cid = $"C{idx}";
            var cite = GetStr(item, "cite");
            if (string.IsNullOrEmpty(cite)) cite = $"{rso}-{cid}";
            var rv = GetStr(item, "validityStatus");
            var rsb = GetStr(item, "supersededBy");
            var rwt = GetStr(item, "warningText");
            var exp = GetStr(item, "explanation");
            bool mand = item.TryGetProperty("isMandatory", out var mProp) && mProp.ValueKind == JsonValueKind.True
                ? true
                : (item.TryGetProperty("isMandatory", out mProp) && mProp.ValueKind == JsonValueKind.False
                    ? false
                    : IsMandatoryText(text));

            rows.Add(new ParsedPageRow(idx, cid, cite, rsn, rso, rv, rsb, rwt, exp, mand, text));
        }

        return rows;
    }

    private static (List<string> Positive, List<string> Negative) ParseQuery(string raw)
    {
        var sb = new StringBuilder(raw.Length);
        foreach (var ch in raw)
        {
            sb.Append(ch switch
            {
                '\u3000' or '，' or '、' or '；' or ';' or ',' => ' ',
                '“' or '”' => '"',
                _ => ch
            });
        }

        var tokens = new List<string>();
        var buf = new StringBuilder();
        bool inQuote = false;
        foreach (var ch in sb.ToString())
        {
            if (ch == '"')
            {
                if (buf.Length > 0 && !string.IsNullOrWhiteSpace(buf.ToString())) tokens.Add(buf.ToString().Trim());
                buf.Clear();
                inQuote = !inQuote;
            }
            else if (char.IsWhiteSpace(ch) && !inQuote)
            {
                if (buf.Length > 0 && !string.IsNullOrWhiteSpace(buf.ToString())) tokens.Add(buf.ToString().Trim());
                buf.Clear();
            }
            else buf.Append(ch);
        }
        if (buf.Length > 0 && !string.IsNullOrWhiteSpace(buf.ToString())) tokens.Add(buf.ToString().Trim());

        var pos = new List<string>();
        var neg = new List<string>();
        var seenP = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var seenN = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var tok in tokens.Take(10))
        {
            bool isNeg = tok.StartsWith('-') || tok.StartsWith('－');
            var target = isNeg ? tok[1..].Trim() : tok;
            if (string.IsNullOrEmpty(target)) continue;
            if (isNeg)
            {
                if (seenN.Add(target)) neg.Add(target);
            }
            else if (seenP.Add(target)) pos.Add(target);
        }

        return (pos, neg);
    }

    private static string? DetectClauseNumber(string raw)
    {
        var compact = new string(raw.Where(c => !char.IsWhiteSpace(c)).ToArray());
        if (compact.StartsWith('第')) compact = compact[1..];
        if (compact.EndsWith('条')) compact = compact[..^1];
        var m = ClauseAnchorRegex().Match(compact);
        if (!m.Success) return null;
        return m.Groups[1].Value + m.Groups[2].Value.ToUpperInvariant();
    }

    /// <summary>
    /// 按行首条文号把整页文本切成条文级行。旧实现整页只存一条：条号取页首第一条，
    /// 整页只要出现「必须/严禁/不得/不应」就标成强条——一页里任何一处强条词都会污染
    /// 整页判定。切分后强条判定落回条文级；页内没有条文号时退回整页一行。
    /// </summary>
    private static List<ParsedPageRow> SplitPageIntoClauseRows(uint pageNo, string text)
    {
        var rows = new List<ParsedPageRow>();
        var buf = new StringBuilder();
        string? cid = null;

        void Flush()
        {
            var seg = buf.ToString().Trim();
            buf.Clear();
            if (seg.Length == 0) return;
            rows.Add(new ParsedPageRow(
                pageNo,
                cid ?? $"第{pageNo}页",
                "", "", "", "", "", "", "",
                IsMandatoryText(seg),
                seg
            ));
            cid = null;
        }

        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.Trim();
            if (line.Length == 0) continue;
            var m = ClauseLineRegex().Match(line);
            if (m.Success && rows.Count < MaxClauseRowsPerPage)
            {
                Flush();
                cid = NormClauseId(m.Groups[1].Value);
            }
            if (buf.Length > 0) buf.Append('\n');
            buf.Append(line);
        }
        Flush();
        return rows;
    }

    /// <summary>把语料里文本化的效力态映射为枚举；映射不出的返回 null（保留文档级启发式结果）。</summary>
    private static StandardStatus? StatusFromRowValidity(string text)
    {
        if (string.IsNullOrEmpty(text)) return null;
        if (text.Contains("废止") || text.Contains("失效")) return StandardStatus.Repealed;
        if (text.Contains("强条") && text.Contains("替代")) return StandardStatus.PartiallySuperseded;
        if (text.Contains("旧版本") || text.Contains("被替代")) return StandardStatus.SupersededByNewerEdition;
        if (text.Contains("现行")) return StandardStatus.CurrentStandard;
        return null;
    }

    private static void ExecutePragma(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static long PragmaLong(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt64(cmd.ExecuteScalar() ?? 0L);
    }

    private static bool TableExists(SqliteConnection conn, string name)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name=$n LIMIT 1";
        cmd.Parameters.AddWithValue("$n", name);
        return cmd.ExecuteScalar() is not null;
    }

    private static int CountScalar(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt32(cmd.ExecuteScalar() ?? 0);
    }

    private static string ComputeSha256(string filePath)
    {
        try
        {
            using var fs = File.OpenRead(filePath);
            var hash = SHA256.HashData(fs);
            return Convert.ToHexStringLower(hash);
        }
        catch { return string.Empty; }
    }
}
