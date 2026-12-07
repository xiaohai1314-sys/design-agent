var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var stdin_exports = {};
__export(stdin_exports, {
  buildIndex: () => buildIndex,
  createDocumentTools: () => createDocumentTools,
  excelCellText: () => excelCellText
});
module.exports = __toCommonJS(stdin_exports);
var import_node_child_process = require("node:child_process");
var import_node_util = require("node:util");
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var import_modelAdapter = require("../modelAdapter");
var import_zod = require("zod");
var import_textSearch = require("./textSearch");
var import_toolNames = require("./toolNames");
const execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
const TEXT_EXT = /* @__PURE__ */ new Set([".md", ".txt", ".csv", ".json", ".html", ".htm"]);
const SUPPORTED_EXT = /* @__PURE__ */ new Set([...TEXT_EXT, ".pdf", ".docx", ".xlsx"]);
const INDEX_FILE = ".design-agent-doc-index.json";
const INDEX_VERSION = 1;
const MAX_FILES = 2e3;
const MAX_CHUNKS_PER_FILE = 400;
const MAX_TOTAL_CHUNKS = 4e4;
const MIN_CHUNK = 20;
const TARGET_CHUNK = 800;
const MAX_CHUNK = 1500;
const DEFAULT_LIMIT = 6;
function stripHtml(raw) {
  return raw.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
function chunkText(raw) {
  const blocks = raw.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const chunks = [];
  let buf = "";
  for (const block of blocks) {
    if (block.length > MAX_CHUNK) {
      if (buf) {
        chunks.push(buf);
        buf = "";
      }
      for (let i = 0; i < block.length; i += MAX_CHUNK) chunks.push(block.slice(i, i + MAX_CHUNK));
      continue;
    }
    if (buf && buf.length + block.length + 1 > TARGET_CHUNK) {
      chunks.push(buf);
      buf = block;
    } else {
      buf = buf ? `${buf}
${block}` : block;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.filter((c) => c.trim().length >= MIN_CHUNK);
}
async function extractPdf(pdfPath, pythonExe, signal) {
  const pyCode = `
import sys
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
p = sys.argv[1]
pages = []
try:
    import fitz
    doc = fitz.open(p)
    for page in doc[:300]:
        pages.append(page.get_text())
except Exception:
    try:
        from pypdf import PdfReader
        r = PdfReader(p)
        for pg in r.pages[:300]:
            pages.append(pg.extract_text() or "")
    except Exception:
        pages = []
print("\\f".join(pages))
`;
  const { stdout } = await execFileAsync(pythonExe, ["-c", pyCode, pdfPath], {
    timeout: 6e4,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8"
    },
    signal
  });
  return stdout.split("\f");
}
async function extractDocx(docxPath) {
  const mammoth = await import("mammoth");
  const res = await mammoth.extractRawText({ path: docxPath });
  return res.value ?? "";
}
function excelCellText(v) {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    const o = v;
    const richText = (text) => {
      if (typeof text === "string") return text;
      if (Array.isArray(text?.richText)) {
        return text.richText.map((r) => r?.text ?? "").join("");
      }
      return null;
    };
    const direct = richText(o);
    if (direct !== null) return direct;
    if (typeof o.result === "string" || typeof o.result === "number" || typeof o.result === "boolean") {
      return String(o.result);
    }
    if (o.formula) return `=${String(o.formula)}`;
    if (o.sharedFormula) return `=${String(o.sharedFormula)}`;
    if (typeof o.hyperlink === "string") {
      const label = richText(o.text) ?? "";
      return label ? `${label} (${o.hyperlink})` : String(o.hyperlink);
    }
    if (o.error) return `#ERR(${String(o.error)})`;
    if (typeof o.text === "string") return o.text;
    try {
      const json = JSON.stringify(o);
      if (json && json !== "{}") return json;
    } catch {
    }
    return "";
  }
  return String(v);
}
async function extractXlsx(xlsxPath) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const lines = [];
  wb.eachSheet((sheet) => {
    lines.push(`## ${sheet.name}`);
    sheet.eachRow((row) => {
      const cells = row.values.slice(1).map((v) => excelCellText(v)).join("	").trim();
      if (cells) lines.push(cells);
    });
  });
  return lines.join("\n");
}
async function extractFile(filePath, pythonExe, signal) {
  const ext = (0, import_node_path.extname)(filePath).toLowerCase();
  if (TEXT_EXT.has(ext)) {
    const raw = (0, import_node_fs.readFileSync)(filePath, "utf8");
    return [{ text: ext === ".html" || ext === ".htm" ? stripHtml(raw) : raw }];
  }
  if (ext === ".pdf") {
    const pages = await extractPdf(filePath, pythonExe, signal);
    return pages.map((text, i) => ({ text, page: i + 1 }));
  }
  if (ext === ".docx") return [{ text: await extractDocx(filePath) }];
  if (ext === ".xlsx") return [{ text: await extractXlsx(filePath) }];
  throw new Error(`\u4E0D\u652F\u6301\u7684\u6587\u6863\u7C7B\u578B\uFF1A${ext}`);
}
function collectDocuments(root, acc = []) {
  if (!root || !(0, import_node_fs.existsSync)(root)) return acc;
  let entries;
  try {
    entries = (0, import_node_fs.readdirSync)(root, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (acc.length >= MAX_FILES) break;
    const full = (0, import_node_path.join)(root, entry.name);
    if (entry.isDirectory()) {
      collectDocuments(full, acc);
    } else if (entry.isFile() && SUPPORTED_EXT.has((0, import_node_path.extname)(entry.name).toLowerCase())) {
      acc.push(full);
    }
  }
  return acc;
}
function indexPath(folder) {
  return (0, import_node_path.join)(folder, INDEX_FILE);
}
function readIndex(folder) {
  try {
    const parsed = JSON.parse((0, import_node_fs.readFileSync)(indexPath(folder), "utf8"));
    if (parsed && parsed.version === INDEX_VERSION && parsed.files && typeof parsed.files === "object") {
      return parsed;
    }
  } catch {
  }
  return { version: INDEX_VERSION, builtAt: "", files: {} };
}
const building = /* @__PURE__ */ new Map();
const folderQueues = /* @__PURE__ */ new Map();
function queueKey(folder) {
  const norm = folder.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}
function enqueueByFolder(folder, task) {
  const key = queueKey(folder);
  const prev = folderQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => void 0).then(task);
  folderQueues.set(
    key,
    next.catch(() => void 0)
  );
  return next;
}
async function buildIndex(folder, pythonExe, signal, force = false) {
  const cacheKey = `${queueKey(folder)}\0${force ? "rebuild" : "incremental"}`;
  const running = building.get(cacheKey);
  if (running) return running;
  const task = enqueueByFolder(folder, async () => {
    const previous = force ? { version: INDEX_VERSION, builtAt: "", files: {} } : readIndex(folder);
    const files = collectDocuments(folder);
    const next = { version: INDEX_VERSION, builtAt: (/* @__PURE__ */ new Date()).toISOString(), files: {} };
    let totalChunks = 0;
    let skippedFiles = 0;
    for (const filePath of files) {
      signal?.throwIfAborted();
      if (totalChunks >= MAX_TOTAL_CHUNKS) {
        skippedFiles += 1;
        continue;
      }
      let stat;
      try {
        stat = (0, import_node_fs.statSync)(filePath);
      } catch {
        continue;
      }
      const prev = previous.files[filePath];
      if (prev && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) {
        next.files[filePath] = prev;
        totalChunks += prev.chunks.length;
        continue;
      }
      try {
        const sections = await extractFile(filePath, pythonExe, signal);
        const chunks = [];
        for (const section of sections) {
          for (const text of chunkText(section.text)) {
            if (chunks.length >= MAX_CHUNKS_PER_FILE) break;
            chunks.push({ i: chunks.length, text, ...section.page ? { page: section.page } : {} });
          }
        }
        totalChunks += chunks.length;
        next.files[filePath] = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          chunks,
          ...chunks.length === 0 ? { error: "\u62BD\u53D6\u4E0D\u5230\u6B63\u6587\uFF08\u53EF\u80FD\u662F\u626B\u63CF\u4EF6\u6216\u52A0\u5BC6\u6587\u6863\uFF09" } : {}
        };
      } catch (err) {
        next.files[filePath] = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          chunks: [],
          error: err instanceof Error ? err.message : String(err)
        };
      }
    }
    if (skippedFiles > 0) {
      next.truncated = `\u7D22\u5F15\u5DF2\u8FBE\u4E0A\u9650\uFF08${MAX_TOTAL_CHUNKS} \u6BB5\uFF09\uFF0C\u8FD8\u6709 ${skippedFiles} \u4E2A\u6587\u4EF6\u672A\u6536\u5F55`;
    }
    let dirty = force;
    if (!dirty) {
      const prevKeys = Object.keys(previous.files);
      const nextKeys = Object.keys(next.files);
      if (prevKeys.length !== nextKeys.length || previous.truncated !== next.truncated) {
        dirty = true;
      } else {
        for (const [key, entry] of Object.entries(next.files)) {
          if (previous.files[key] !== entry) {
            dirty = true;
            break;
          }
        }
      }
    }
    if (!dirty) return { ...next, builtAt: previous.builtAt };
    try {
      const tmpPath = `${indexPath(folder)}.${(0, import_node_crypto.randomUUID)()}.tmp`;
      (0, import_node_fs.writeFileSync)(tmpPath, `${JSON.stringify(next)}
`, "utf8");
      (0, import_node_fs.renameSync)(tmpPath, indexPath(folder));
    } catch {
    }
    return next;
  })();
  building.set(cacheKey, task);
  try {
    return await task;
  } finally {
    building.delete(cacheKey);
  }
}
function fileLabel(folder, filePath) {
  return (0, import_node_path.relative)(folder, filePath).split(import_node_path.sep).join("/");
}
function createDocumentTools(params) {
  const tool = new import_modelAdapter.DynamicStructuredTool({
    name: import_toolNames.TOOL_NAMES.SEARCH_DOCUMENTS,
    description: "\u672C\u5730\u6587\u6863\u77E5\u8BC6\u5E93\u68C0\u7D22\uFF1A\u68C0\u7D22\u7528\u6237\u653E\u5728\u300C\u6587\u6863\u77E5\u8BC6\u5E93\u76EE\u5F55\u300D\u91CC\u7684 PDF / Word / Excel / Markdown / TXT \u5168\u6587\uFF0C\u8FD4\u56DE\u547D\u4E2D\u7684\u539F\u6587\u7247\u6BB5\u3001\u6240\u5728\u6587\u4EF6\u4E0E\u76F8\u5173\u5EA6\u3002\u7528\u6237\u95EE\u300C\u6211\u4E4B\u524D\u90A3\u4EFD\u8D44\u6599\u91CC\u600E\u4E48\u5199\u7684\u300D\u300C\u8FD9\u51E0\u767E\u9875 PDF \u91CC\u6709\u6CA1\u6709\u63D0\u5230 X\u300D\uFF0C\u6216\u9700\u8981\u5F15\u7528\u7528\u6237\u81EA\u6709\u6587\u6863\u800C\u4E0D\u662F\u516C\u5F00\u89C4\u8303\u65F6\u7528\u5B83\u3002\u68C0\u7D22\u662F\u5173\u952E\u8BCD\uFF08\u4E2D\u6587\u6309 2/3-gram \u5207\u5206\uFF09\u5339\u914D\uFF0C\u4E0D\u662F\u8BED\u4E49\u5339\u914D\u2014\u2014\u6362\u4E2A\u8BF4\u6CD5\u53EF\u80FD\u67E5\u4E0D\u5230\uFF0C\u8981\u6362\u5173\u952E\u8BCD\u518D\u8BD5\u3002",
    schema: import_zod.z.object({
      query: import_zod.z.string().describe("\u68C0\u7D22\u8BCD\u6216\u95EE\u53E5\uFF1B\u7528\u6587\u6863\u91CC\u53EF\u80FD\u51FA\u73B0\u7684\u539F\u8BCD\uFF0C\u6BD4\u6574\u53E5\u63D0\u95EE\u66F4\u5BB9\u6613\u547D\u4E2D"),
      action: import_zod.z.enum(["search", "list"]).optional().describe("search = \u68C0\u7D22\u6B63\u6587\uFF08\u9ED8\u8BA4\uFF09\uFF1Blist = \u53EA\u5217\u51FA\u5E93\u91CC\u7684\u6587\u4EF6\u6E05\u5355"),
      limit: import_zod.z.number().int().min(1).max(20).optional().describe("\u8FD4\u56DE\u6761\u6570\uFF0C\u9ED8\u8BA4 6"),
      path_filter: import_zod.z.string().optional().describe("\u53EA\u770B\u8DEF\u5F84\u5305\u542B\u8FD9\u4E2A\u7247\u6BB5\u7684\u6587\u4EF6\uFF08\u5982\u201C\u7ED3\u6784\u201D\u201C2024\u201D\uFF09\uFF0C\u53EF\u7F29\u5C0F\u8303\u56F4"),
      rebuild: import_zod.z.boolean().optional().describe("\u5F3A\u5236\u91CD\u65B0\u62BD\u53D6\u5168\u90E8\u6587\u4EF6\uFF08\u6587\u6863\u66F4\u65B0\u540E\u4ECD\u67E5\u4E0D\u5230\u65F6\u7528\uFF09")
    }),
    func: async ({ query, action, limit, path_filter, rebuild }, _runManager, config) => {
      const signal = config?.signal;
      const folder = params.documentFolder?.trim();
      if (!folder || !(0, import_node_fs.existsSync)(folder)) {
        return "\u6587\u6863\u77E5\u8BC6\u5E93\u76EE\u5F55\u5C1A\u672A\u914D\u7F6E\u6216\u4E3A\u7A7A\u3002\u53EF\u5728\u300C\u8BBE\u7F6E \u2192 \u672C\u5730\u89C4\u8303\u4E0E\u6587\u6863\u5E93 \u2192 \u6587\u6863\u77E5\u8BC6\u5E93\u76EE\u5F55\u300D\u6307\u5B9A\u5B58\u653E PDF / Word / Excel / Markdown \u7684\u6587\u4EF6\u5939\u3002";
      }
      const index = await buildIndex(folder, params.pythonExe, signal, Boolean(rebuild));
      const entries = Object.entries(index.files);
      const indexedChunks = entries.reduce((sum, [, e]) => sum + e.chunks.length, 0);
      if (action === "list") {
        const rows = entries.filter(([p]) => !path_filter || fileLabel(folder, p).toLowerCase().includes(path_filter.toLowerCase())).map(([p, e]) => ({
          file: fileLabel(folder, p),
          chunks: e.chunks.length,
          ...e.error ? { error: e.error } : {}
        })).sort((a, b) => a.file.localeCompare(b.file));
        return JSON.stringify(
          {
            folder,
            indexedFiles: entries.filter(([, e]) => e.chunks.length > 0).length,
            failedFiles: entries.filter(([, e]) => e.error).length,
            ...index.truncated ? { truncated: index.truncated } : {},
            files: rows
          },
          null,
          2
        );
      }
      if (indexedChunks === 0) {
        return `\u6587\u6863\u77E5\u8BC6\u5E93\u76EE\u5F55\uFF08${folder}\uFF09\u91CC\u6CA1\u6709\u53EF\u68C0\u7D22\u7684\u6B63\u6587\uFF1A${entries.length === 0 ? "\u76EE\u5F55\u4E2D\u672A\u627E\u5230 .pdf / .docx / .xlsx / .md / .txt \u6587\u4EF6\u3002" : `\u627E\u5230 ${entries.length} \u4E2A\u6587\u4EF6\u4F46\u90FD\u62BD\u53D6\u4E0D\u51FA\u6587\u5B57\uFF08\u53EF\u80FD\u662F\u626B\u63CF\u4EF6\u3001\u52A0\u5BC6\u6587\u6863\u6216\u7EAF\u56FE\u7247 PDF\uFF09\u3002`}`;
      }
      const tokens = (0, import_textSearch.tokenizeQuery)(query);
      const filterLower = path_filter?.toLowerCase();
      const scored = [];
      for (const [filePath, entry] of entries) {
        if (entry.chunks.length === 0) continue;
        const label = fileLabel(folder, filePath);
        if (filterLower && !label.toLowerCase().includes(filterLower)) continue;
        const nameScore = (0, import_textSearch.scoreText)(label, tokens, query);
        entry.chunks.forEach((chunk, idx) => {
          const s = (0, import_textSearch.scoreText)(chunk.text, tokens, query) + (idx === 0 ? nameScore : 0);
          if (s > 0) {
            scored.push({
              file: label,
              path: filePath,
              chunkIndex: chunk.i,
              ...chunk.page ? { page: chunk.page } : {},
              score: s,
              text: chunk.text
            });
          }
        });
      }
      scored.sort((a, b) => b.score - a.score);
      const hits = scored.slice(0, limit ?? DEFAULT_LIMIT);
      return JSON.stringify(
        {
          folder,
          indexedFiles: entries.filter(([, e]) => e.chunks.length > 0).length,
          indexedChunks,
          vectorUsed: false,
          vectorNote: "\u5173\u952E\u8BCD\u68C0\u7D22\uFF08\u4E2D\u6587\u6309 2/3-gram \u5207\u5206\uFF09\uFF1B\u6CA1\u6709\u6587\u672C\u5411\u91CF\u6A21\u578B\uFF0C\u6362\u8BF4\u6CD5\u53EF\u80FD\u53EC\u56DE\u4E0D\u5230",
          ...index.truncated ? { truncated: index.truncated } : {},
          total: hits.length,
          hits
        },
        null,
        2
      );
    }
  });
  return [tool];
}
