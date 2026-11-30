#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Adobe InDesign MCP 服务（Windows COM）。

通过 pywin32 连接本机正在运行的 InDesign（CC 2022+），用 ExtendScript
（app.DoScript）完成文档、页面、文字、图形、置入与导出操作。

坐标与尺寸统一按毫米；脚本内部会先切换 InDesign 的测量单位。
"""
from __future__ import annotations

import contextlib
import json
import sys

if sys.platform != "win32":
    raise ImportError("InDesign 连接器仅支持 Windows")

import pythoncom
import win32com.client
from fastmcp import FastMCP

mcp = FastMCP("indesign-mcp")

PROG_IDS = (
    "InDesign.Application.2026",
    "InDesign.Application.CC.2026",
    "InDesign.Application.2025",
    "InDesign.Application.CC.2025",
    "InDesign.Application.2024",
    "InDesign.Application.CC.2024",
    "InDesign.Application.2023",
    "InDesign.Application.CC.2023",
    "InDesign.Application.2022",
    "InDesign.Application.CC.2022",
    "InDesign.Application",
)

# idScriptLanguage.idJavascript
JS_LANGUAGE = 1246973031

UNIT_PREFIX = "app.scriptPreferences.measurementUnit = MeasurementUnits.MILLIMETERS;"


def js(value) -> str:
    return json.dumps(value, ensure_ascii=False)


@contextlib.contextmanager
def com_app():
    pythoncom.CoInitialize()
    try:
        app = None
        for prog_id in PROG_IDS:
            try:
                app = win32com.client.GetActiveObject(prog_id)
                break
            except Exception:  # noqa: BLE001
                continue
        if app is None:
            for prog_id in PROG_IDS:
                try:
                    app = win32com.client.Dispatch(prog_id)
                    break
                except Exception:  # noqa: BLE001
                    continue
        if app is None:
            raise RuntimeError("未找到 InDesign（需要 CC 2022 或更高，并先启动）")
        yield app
    finally:
        pythoncom.CoUninitialize()


def run_jsx(body: str) -> dict:
    script = (
        "(function(){try{"
        + UNIT_PREFIX
        + body
        + "}catch(e){return JSON.stringify({ok:false,error:String((e&&e.message)||e)})}})()"
    )
    try:
        with com_app() as app:
            result = app.DoScript(script, JS_LANGUAGE)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}
    if isinstance(result, str):
        try:
            return json.loads(result)
        except Exception:  # noqa: BLE001
            return {"ok": True, "result": result}
    return {"ok": True, "result": result}


def dump(result: dict) -> str:
    return json.dumps(result, ensure_ascii=False)


def active_doc_guard(alias: str = "doc") -> str:
    return (
        f"if(app.documents.length===0) return JSON.stringify({{ok:false,error:'没有打开的文档'}});"
        f"var {alias}=app.activeDocument;"
    )


@mcp.tool()
def connect() -> str:
    """连接 InDesign 并返回版本、文档数量与当前文档名。"""
    return dump(
        run_jsx(
            "return JSON.stringify({ok:true,version:String(app.version),"
            "documents:app.documents.length,"
            "active:app.documents.length?String(app.activeDocument.name):null});"
        )
    )


@mcp.tool()
def document_info() -> str:
    """读取当前文档的路径、页面、尺寸与图层。"""
    return dump(
        run_jsx(
            active_doc_guard()
            + "var pages=[];for(var i=0;i<doc.pages.length;i++){var p=doc.pages[i];"
            "pages.push({name:String(p.name),width:Number(p.bounds[3])-Number(p.bounds[1]),"
            "height:Number(p.bounds[2])-Number(p.bounds[0])});}"
            "var layers=[];for(var j=0;j<doc.layers.length;j++){layers.push(String(doc.layers[j].name));}"
            "return JSON.stringify({ok:true,name:String(doc.name),path:String(doc.fullName||''),"
            "pages:pages,layers:layers});"
        )
    )


@mcp.tool()
def create_document(width: float = 210, height: float = 297, pages: int = 1, margins: float = 10) -> str:
    """新建文档；尺寸单位毫米。"""
    return dump(
        run_jsx(
            f"var doc=app.documents.add();"
            f"doc.documentPreferences.pageWidth={js(width)};"
            f"doc.documentPreferences.pageHeight={js(height)};"
            f"doc.documentPreferences.pagesPerDocument={js(int(pages))};"
            f"doc.marginPreferences.top={js(margins)};doc.marginPreferences.bottom={js(margins)};"
            f"doc.marginPreferences.left={js(margins)};doc.marginPreferences.right={js(margins)};"
            "return JSON.stringify({ok:true,name:String(doc.name),pages:doc.pages.length});"
        )
    )


@mcp.tool()
def open_document(path: str) -> str:
    """打开指定路径的 InDesign 文档。"""
    return dump(
        run_jsx(
            f"var f=File({js(path)});if(!f.exists) return JSON.stringify({{ok:false,error:'文件不存在'}});"
            "var doc=app.open(f);"
            "return JSON.stringify({ok:true,name:String(doc.name),pages:doc.pages.length});"
        )
    )


@mcp.tool()
def save_document(path: str = "") -> str:
    """保存当前文档；给了路径则另存为。"""
    body = active_doc_guard()
    if path:
        body += f"doc.save(File({js(path)}));"
    else:
        body += "doc.save();"
    return dump(run_jsx(body + "return JSON.stringify({ok:true,name:String(doc.name)});"))


@mcp.tool()
def close_document(save: bool = False) -> str:
    """关闭当前文档；save=true 时先保存。"""
    save_expr = "SaveOptions.YES" if save else "SaveOptions.NO"
    return dump(
        run_jsx(
            active_doc_guard()
            + f"doc.close({save_expr});"
            "return JSON.stringify({ok:true});"
        )
    )


@mcp.tool()
def list_pages() -> str:
    """列出页面名称与尺寸。"""
    return dump(
        run_jsx(
            active_doc_guard()
            + "var out=[];for(var i=0;i<doc.pages.length;i++){var p=doc.pages[i];"
            "out.push({name:String(p.name),width:Number(p.bounds[3])-Number(p.bounds[1]),"
            "height:Number(p.bounds[2])-Number(p.bounds[0])});}"
            "return JSON.stringify({ok:true,pages:out});"
        )
    )


@mcp.tool()
def add_page() -> str:
    """在当前文档末尾新增一页。"""
    return dump(
        run_jsx(
            active_doc_guard()
            + "var p=doc.pages.add();"
            "return JSON.stringify({ok:true,page:String(p.name),pages:doc.pages.length});"
        )
    )


def page_lookup(index: int) -> str:
    return f"var page=doc.pages[{int(index)}];if(!page) return JSON.stringify({{ok:false,error:'页码越界'}});"


@mcp.tool()
def create_text_frame(
    page: int,
    bounds: list[float],
    text: str,
    font_size: float = 10,
    font: str = "",
    color: str = ""
) -> str:
    """在指定页创建文本框；bounds 为 [上, 左, 下, 右]（毫米）。"""
    font_part = f"tf.appliedFont={js(font)};" if font else ""
    color_part = f"tf.fillColor=doc.colors.itemByName({js(color)});" if color else ""
    return dump(
        run_jsx(
            active_doc_guard()
            + page_lookup(page)
            + f"var tf=page.textFrames.add();tf.geometricBounds={js(bounds)};"
            f"tf.contents={js(text)};tf.texts[0].pointSize={js(font_size)};"
            + font_part
            + color_part
            + "return JSON.stringify({ok:true,page:String(page.name),id:Number(tf.id)});"
        )
    )


def _shape_tool(kind: str, page: int, bounds: list[float], fill: str) -> str:
    fill_part = f"shape.fillColor=doc.colors.itemByName({js(fill)});" if fill else ""
    return dump(
        run_jsx(
            active_doc_guard()
            + page_lookup(page)
            + f"var shape=page.{kind}.add();shape.geometricBounds={js(bounds)};"
            + fill_part
            + "return JSON.stringify({ok:true,page:String(page.name),id:Number(shape.id)});"
        )
    )


@mcp.tool()
def create_rectangle(page: int, bounds: list[float], fill: str = "") -> str:
    """在指定页创建矩形；bounds 为 [上, 左, 下, 右]（毫米），fill 为色板名。"""
    return _shape_tool("rectangles", page, bounds, fill)


@mcp.tool()
def create_ellipse(page: int, bounds: list[float], fill: str = "") -> str:
    """在指定页创建椭圆；参数同 create_rectangle。"""
    return _shape_tool("ovals", page, bounds, fill)


@mcp.tool()
def place_image(page: int, bounds: list[float], path: str) -> str:
    """把图片置入指定页的矩形框；bounds 为 [上, 左, 下, 右]（毫米）。"""
    return dump(
        run_jsx(
            active_doc_guard()
            + page_lookup(page)
            + f"var f=File({js(path)});if(!f.exists) return JSON.stringify({{ok:false,error:'图片不存在'}});"
            f"var frame=page.rectangles.add();frame.geometricBounds={js(bounds)};"
            "frame.place(f);"
            "return JSON.stringify({ok:true,page:String(page.name),id:Number(frame.id)});"
        )
    )


@mcp.tool()
def export_pdf(path: str, preset: str = "") -> str:
    """把当前文档导出为 PDF。"""
    preset_part = f"doc.exportFile(ExportFormat.PDF_TYPE, File({js(path)}), false, {js(preset)});" if preset else (
        f"doc.exportFile(ExportFormat.PDF_TYPE, File({js(path)}));"
    )
    return dump(
        run_jsx(
            active_doc_guard()
            + preset_part
            + "return JSON.stringify({ok:true,path:" + js(path) + "});"
        )
    )


@mcp.tool()
def export_images(folder: str, format: str = "JPG") -> str:
    """把全部页面导出为图片；format 支持 JPG / PNG。"""
    fmt = "PNG_FORMAT" if format.upper() == "PNG" else "JPG"
    return dump(
        run_jsx(
            active_doc_guard()
            + f"var dir=Folder({js(folder)});if(!dir.exists) dir.create();"
            + f"doc.exportFile(ExportFormat.{fmt}, dir, false);"
            "return JSON.stringify({ok:true,folder:" + js(folder) + "});"
        )
    )


@mcp.tool()
def run_script(code: str) -> str:
    """执行任意 ExtendScript（高级用法；出错会原样返回错误）。"""
    return dump(run_jsx(code))


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
