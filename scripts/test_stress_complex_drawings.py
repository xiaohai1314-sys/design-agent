#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""高难度复杂施工图合成压测套件（第 3 点实战化压测基线）。

覆盖四大高难场景：
  A. 斜墙 / 弧墙 / 异形柱 / 凹轮廓（L 形 & U 形）多坡屋顶：提取、精修、GLB 导出、原图独立核对
  B. 脏图层 / 非标缩写（QT/MC/FJ）/ 天正自定义对象告警 / 极远飞点 / 重复墙线 / 多图幅同图平铺
  C. 超大户型 5 层整楼（B1 + 1F~4F，40 间房、210 洞口，每层不同层高）端到端性能、变更联动、交付与回滚
  D. 多专业机电碰撞（暖通/给排水/桥架/梁/洞口 + 跨层立管）：顺序无关复检、隐藏构件拦截、删除构件 GLB 导出

用法：
  resources\\runtime\\python\\python.exe scripts\\test_stress_complex_drawings.py
"""
import copy
import hashlib
import json
import math
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CAD_SCRIPTS = ROOT / "resources" / "skills" / "cad" / "scripts"
REPORT_SCRIPTS = ROOT / "resources" / "skills" / "report-pack" / "scripts"
for p in (CAD_SCRIPTS, REPORT_SCRIPTS):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import ezdxf  # noqa: E402
import cad_core  # noqa: E402
import caddiagnose  # noqa: E402
import clash_check  # noqa: E402
import clash_export_glb  # noqa: E402
import plan_budget  # noqa: E402
import plan_export_glb  # noqa: E402
import plan_extract  # noqa: E402
import plan_model_pipeline  # noqa: E402
import plan_original_check  # noqa: E402
import plan_quantity  # noqa: E402
import plan_revise  # noqa: E402
import plan_roof  # noqa: E402
import plan_storey  # noqa: E402
import project_change  # noqa: E402
import build_web_report  # noqa: E402
import validate_web_report  # noqa: E402
import pipeline_status  # noqa: E402
import project_delivery  # noqa: E402

PASS: list[str] = []
FAIL: list[tuple[str, object, object]] = []
TIMINGS: list[tuple[str, float]] = []


def check(name: str, got, expected=True):
    if got == expected:
        PASS.append(name)
        print(f"  ✅ {name}")
    else:
        FAIL.append((name, got, expected))
        print(f"  ❌ {name}：得到 {got!r}，期望 {expected!r}")


def _add_wall_pair(msp, x0, y0, x1, y1, thickness, layer="WALL"):
    """按中心线与厚度画一对平行墙线。"""
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    nx, ny = -dy / length * (thickness / 2.0), dx / length * (thickness / 2.0)
    msp.add_line((x0 + nx, y0 + ny), (x1 + nx, y1 + ny), dxfattribs={"layer": layer})
    msp.add_line((x0 - nx, y0 - ny), (x1 - nx, y1 - ny), dxfattribs={"layer": layer})


def _add_door_on_wall(msp, x0, y0, x1, y1, offset, width, layer="DOOR"):
    """沿任意方向墙体画门叶 + 90° 门弧，供 plan_extract 识别。"""
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    ux, uy = dx / length, dy / length
    nx, ny = -uy, ux
    hinge = (x0 + ux * offset, y0 + uy * offset)
    leaf_end = (hinge[0] + nx * width, hinge[1] + ny * width)
    msp.add_line(hinge, leaf_end, dxfattribs={"layer": layer})
    a0 = math.degrees(math.atan2(uy, ux)) % 360.0
    a1 = math.degrees(math.atan2(ny, nx)) % 360.0
    msp.add_arc(hinge, radius=width, start_angle=a0, end_angle=a1, dxfattribs={"layer": layer})


def _run_extract(dxf_path: Path, out_path: Path, extra_args: list[str] | None = None, expect_fail: bool = False) -> subprocess.CompletedProcess:
    cmd = [sys.executable, str(CAD_SCRIPTS / "plan_extract.py"), str(dxf_path), "--out", str(out_path)]
    if extra_args:
        cmd.extend(extra_args)
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    if proc.returncode != 0 and not expect_fail:
        msg = (proc.stderr or proc.stdout or "").strip()
        if msg:
            print(f"    [extract stderr/stdout rc={proc.returncode}] {msg[:400]}")
    return proc


def _list_frames_text(dxf_path: Path) -> subprocess.CompletedProcess:
    cmd = [sys.executable, str(CAD_SCRIPTS / "plan_extract.py"), str(dxf_path), "--list-plans"]
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)


def _read_glb_json(glb_path: Path) -> dict:
    raw = glb_path.read_bytes()
    assert raw[:4] == b"glTF"
    chunk_len, chunk_type = struct.unpack_from("<II", raw, 12)
    assert chunk_type == 0x4E4F534A
    return json.loads(raw[20 : 20 + chunk_len].decode("utf-8"))


# ==============================================================================
# Suite A: 斜墙 / 弧墙 / 异形柱 / 凹轮廓（L 形 & U 形）多坡屋顶
# ==============================================================================
def suite_a_diagonal_curved_and_concave_roofs():
    print("\n=== 压测 A：斜墙 / 弧墙 / 凹轮廓多坡屋顶全链路 ===")
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        # A1. 斜墙 + 弧墙 + 门洞 DXF 提取与原图核对
        dxf_path = root / "diag_curve.dxf"
        doc = ezdxf.new("R2010")
        doc.header["$INSUNITS"] = 4
        msp = doc.modelspace()
        # 构造一个五边形切角房间：含 45° 斜墙（从 (4000, 0) 到 (6000, 2000)）+ 90° 同心弧形转角外墙
        # 先画主封闭房间（含一条斜墙）
        pts = [(0, 0), (4000, 0), (6000, 2000), (6000, 5000), (0, 5000)]
        for i in range(len(pts)):
            p0, p1 = pts[i], pts[(i + 1) % len(pts)]
            _add_wall_pair(msp, p0[0], p0[1], p1[0], p1[1], 240, layer="WALL")
        # 在底墙与斜墙上各开一扇 900mm 门
        _add_door_on_wall(msp, 0, 0, 4000, 0, 1200, 900, layer="DOOR")
        _add_door_on_wall(msp, 4000, 0, 6000, 2000, 900, 900, layer="DOOR")
        # 房间闭合轮廓 + 房间文字
        msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "ROOM"})
        msp.add_text("异形展厅", dxfattribs={"layer": "TEXT", "height": 250, "insert": (2500, 2500)})
        # 再在右侧独立加一段 90° 同心弧形景观墙（圆心 (9000, 1000)，中心半径 2000，厚 240 → 内 1880 / 外 2120）
        msp.add_arc((9000, 1000), radius=1880, start_angle=0, end_angle=90, dxfattribs={"layer": "WALL"})
        msp.add_arc((9000, 1000), radius=2120, start_angle=0, end_angle=90, dxfattribs={"layer": "WALL"})
        doc.saveas(dxf_path)

        plan_path = root / "diag_curve.plan.json"
        ext = _run_extract(dxf_path, plan_path, ["--height", "3200", "--force"])
        check("A1.0 含斜墙+弧墙 DXF 通过 plan_extract CLI 成功提取",
              (ext.returncode, plan_path.is_file()),
              (0, True))
        plan_data = json.loads(plan_path.read_text(encoding="utf-8")) if plan_path.is_file() else {}

        walls = plan_data.get("walls") or []
        diag_walls = [
            w for w in walls
            if not w.get("curve")
            and abs(w["end"][0] - w["start"][0]) > 500
            and abs(w["end"][1] - w["start"][1]) > 500
        ]
        curved_walls = [w for w in walls if w.get("curve")]
        check("A1.1 同时提取 45° 斜墙与 90° 同心弧形墙",
              (len(diag_walls) >= 1, len(curved_walls) >= 1),
              (True, True))
        if curved_walls:
            cw = curved_walls[0]
            check("A1.2 弧形墙厚度与中心半径还原准确（240mm / R=2000）",
                  (abs(cw["thickness"] - 240) <= 5, abs(cw["curve"]["radius"] - 2000) <= 10),
                  (True, True))
        else:
            check("A1.2 弧形墙厚度与中心半径还原准确（240mm / R=2000）", False, True)

        doors = [o for o in (plan_data.get("openings") or []) if o.get("type") == "door"]
        diag_ids = {w["id"] for w in diag_walls}
        diag_doors = [o for o in doors if o.get("wall") in diag_ids]
        check("A1.3 水平墙与 45° 斜墙上的门洞均被准确识别并挂接",
              (len(doors) >= 2, len(diag_doors) >= 1),
              (True, True))

        # A2. 原图独立核对：原图通过 -> 斜墙反向重画且原位门通过 -> 斜墙门移位 700mm 必须拦截
        orig_ok = plan_original_check.check_plan(plan_data, source_override=dxf_path) if plan_data else {"ok": False, "status": "missing"}
        check("A2.1 含斜墙+弧墙平面原图核对基线通过",
              (orig_ok["ok"], orig_ok["status"]),
              (True, "passed"))

        if diag_walls and diag_doors:
            dw = diag_walls[0]
            dd = diag_doors[0]
            dw_len = math.dist(dw["start"], dw["end"])
            # 反向重画斜墙（换新编号 W999）并按 墙长 - offset - width 换算门洞位置
            rev_plan = copy.deepcopy(plan_data)
            for w in rev_plan["walls"]:
                if w["id"] == dw["id"]:
                    w["id"] = "W999"
                    w["start"], w["end"] = list(w["end"]), list(w["start"])
            for o in rev_plan["openings"]:
                if o["id"] == dd["id"]:
                    o["wall"] = "W999"
                    o["offset"] = round(dw_len - o["offset"] - o["width"], 2)
            rev_chk = plan_original_check.check_plan(rev_plan, source_override=dxf_path)
            check("A2.2 斜墙反向重画（新编号）原位门洞核对通过",
                  (rev_chk["ok"], rev_chk["status"]),
                  (True, "passed"))

            # 同样的反向斜墙，故意不换算（或移位 700mm）必须拦截
            shifted_plan = copy.deepcopy(rev_plan)
            for o in shifted_plan["openings"]:
                if o["id"] == dd["id"]:
                    o["offset"] = max(0.0, o["offset"] - 700.0) if o["offset"] >= 700.0 else o["offset"] + 700.0
            shift_chk = plan_original_check.check_plan(shifted_plan, source_override=dxf_path)
            check("A2.3 反向斜墙门洞移位 700mm 被原图核对拦截",
                  shift_chk["ok"],
                  False)
        else:
            check("A2.2 斜墙反向重画（新编号）原位门洞核对通过", False, True)
            check("A2.3 反向斜墙门洞移位 700mm 被原图核对拦截", False, True)

        # A3. 凹轮廓（L 形 & U 形）多坡屋顶几何守恒与连续性压测
        l_outline = [(0, 0), (10000, 0), (10000, 4500), (4500, 4500), (4500, 9000), (0, 9000)]
        l_roof, l_warn = plan_roof.roof_faces(l_outline, form="hip", pitch=30.0, overhang=600.0)
        l_outline_area = abs(plan_roof.polygon_area(l_roof["outline"])) / 1e6
        l_faces_proj = sum(abs(plan_roof.polygon_area([(p[0], p[1]) for p in f["polygon"]])) / 1e6 for f in l_roof["faces"])
        l_valleys = [c for c in l_roof["creases"] if c["kind"] == "valley"]
        check("A3.1 L 形凹轮廓四坡屋顶（挑檐 600）生成天沟且投影面积守恒",
              (len(l_valleys) >= 1, abs(l_faces_proj - l_outline_area) < 0.05, len(l_warn) == 0),
              (True, True, True))

        # U 形双凹角轮廓四坡屋顶
        u_outline = [
            (0, 0), (12000, 0), (12000, 8000), (8000, 8000),
            (8000, 4000), (4000, 4000), (4000, 8000), (0, 8000),
        ]
        u_roof, u_warn = plan_roof.roof_faces(u_outline, form="hip", pitch=28.0, overhang=500.0)
        u_outline_area = abs(plan_roof.polygon_area(u_roof["outline"])) / 1e6
        u_faces_proj = sum(abs(plan_roof.polygon_area([(p[0], p[1]) for p in f["polygon"]])) / 1e6 for f in u_roof["faces"])
        u_valleys = [c for c in u_roof["creases"] if c["kind"] == "valley"]
        check("A3.2 U 形双凹角四坡屋顶（挑檐 500）生成双天沟且投影面积守恒",
              (len(u_valleys) >= 2, abs(u_faces_proj - u_outline_area) < 0.08, len(u_warn) == 0),
              (True, True, True))

        # L 形凹轮廓强行选双坡 gable 必须给出凹角警告
        _g_roof, g_warn = plan_roof.roof_faces(l_outline, form="gable", pitch=30.0, ridge=[(0, 2250), (10000, 2250)])
        check("A3.3 凹轮廓误选双坡屋顶时触发明确警告",
              any("凹角" in w or "分" in w for w in g_warn),
              True)

        # A4. 精修写入 L 形坡屋顶 + 导出 GLB 验证含屋顶网格且总高高于檐口
        l_plan = {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "storey": {"height": 3000, "height_source": "user", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [10000, 0], "thickness": 240, "height": 3000, "height_source": "storey"},
                {"id": "W2", "start": [10000, 0], "end": [10000, 4500], "thickness": 240, "height": 3000, "height_source": "storey"},
                {"id": "W3", "start": [10000, 4500], "end": [4500, 4500], "thickness": 240, "height": 3000, "height_source": "storey"},
                {"id": "W4", "start": [4500, 4500], "end": [4500, 9000], "thickness": 240, "height": 3000, "height_source": "storey"},
                {"id": "W5", "start": [4500, 9000], "end": [0, 9000], "thickness": 240, "height": 3000, "height_source": "storey"},
                {"id": "W6", "start": [0, 9000], "end": [0, 0], "thickness": 240, "height": 3000, "height_source": "storey"},
            ],
            "openings": [
                {"id": "D1", "type": "door", "wall": "W1", "offset": 1500, "width": 1000, "height": 2100, "sill": 0},
            ],
            "columns": [],
            "rooms": [
                {"id": "R1", "name": "L形客厅", "polygon": [list(p) for p in l_outline], "area_m2": round(abs(plan_roof.polygon_area(l_outline)) / 1e6, 2), "confidence": "high"},
            ],
            "roofs": [
                {"id": "RF1", "outline": [list(p) for p in l_outline], "form": "hip", "pitch": 30.0, "overhang": 600.0},
            ],
        }
        revised_l, _summary = plan_revise.revise(l_plan, copy.deepcopy(l_plan))
        revised_l_path = root / "l_roof.plan.json"
        revised_l_path.write_text(json.dumps(revised_l, ensure_ascii=False), encoding="utf-8")
        roof_glb = root / "l_roof.glb"
        stats = plan_export_glb.export_plan_or_building_to_glb(revised_l_path, roof_glb)
        glb_json = _read_glb_json(roof_glb)
        # 在 glTF 坐标系（Y-up，单位 m）检查屋顶节点最大高度 > 3.0m（檐口 3.0m + 坡顶升高 > 4.0m）
        max_y_m = max(
            (acc["max"][1] for acc in glb_json.get("accessors", []) if isinstance(acc.get("max"), list) and len(acc["max"]) == 3),
            default=0.0,
        )
        check("A4.1 精修 L 形四坡屋顶并导出 GLB 网格成功且屋脊高度高于层顶（> 4.0m）",
              (roof_glb.is_file(), stats.get("triangles", 0) > 50, max_y_m > 4.0),
              (True, True, True))

        # A5. 自动建模管线对斜墙+弧形墙的处理：验证不崩溃、导出 GLB 实测完成且原图核对通过
        if plan_path.is_file():
            pipe_out = root / "pipe_diag_curve"
            pipe_res = plan_model_pipeline.run_pipeline(plan_path, pipe_out)
            check("A5.1 含斜墙+弧墙的 plan_model_pipeline 稳定完成、通过原图核对并输出验收报告",
                  (isinstance(pipe_res, dict),
                   "readyToDeliver" in pipe_res,
                   bool((pipe_res.get("originalCheck") or {}).get("ok")),
                   (pipe_out / "acceptance" / "original-check.json").is_file()),
                  (True, True, True, True))
        else:
            check("A5.1 含斜墙+弧墙的 plan_model_pipeline 稳定完成、通过原图核对并输出验收报告", False, True)

    TIMINGS.append(("Suite A（斜墙/弧墙/凹轮廓坡屋顶）", time.perf_counter() - t0))


# ==============================================================================
# Suite B: 脏图层 / 非标缩写 / 天正对象 / 飞点 / 重复墙线 / 多图幅混合
# ==============================================================================
def suite_b_dirty_layers_tangent_and_multiframe():
    print("\n=== 压测 B：脏图层 / 非标缩写 / 天正告警 / 飞点 / 多图幅混合 ===")
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        # B1. 非标缩写图层（QT/MC/FJ）+ 3 倍重复叠画墙线 + 退化零长线 + 嵌套门块 + 极远飞点
        dirty_dxf = root / "dirty_plan.dxf"
        doc = ezdxf.new("R2010")
        doc.header["$INSUNITS"] = 4
        msp = doc.modelspace()
        # 画 6000×4000 矩形房间，但每面墙故意叠画 3 遍（模拟脏施工图重复线）
        rect = [(0, 0), (6000, 0), (6000, 4000), (0, 4000)]
        for _dup in range(3):
            for i in range(4):
                p0, p1 = rect[i], rect[(i + 1) % 4]
                _add_wall_pair(msp, p0[0], p0[1], p1[0], p1[1], 240, layer="QT")
        # 故意塞入退化零长线段
        msp.add_line((1000, 1000), (1000, 1000), dxfattribs={"layer": "QT"})
        # 嵌套 2 层块画一扇 900mm 门：INNER_DOOR -> OUTER_DOOR -> INSERT
        inner_blk = doc.blocks.new("INNER_DOOR")
        inner_blk.add_line((0, 0), (0, 900), dxfattribs={"layer": "MC"})
        inner_blk.add_arc((0, 0), radius=900, start_angle=0, end_angle=90, dxfattribs={"layer": "MC"})
        outer_blk = doc.blocks.new("OUTER_DOOR")
        outer_blk.add_blockref("INNER_DOOR", (0, 0), dxfattribs={"layer": "MC"})
        msp.add_blockref("OUTER_DOOR", (2000, 0), dxfattribs={"layer": "MC"})
        # 非标房间层 FJ + 文字
        msp.add_lwpolyline(rect, close=True, dxfattribs={"layer": "FJ"})
        msp.add_text("主卧", dxfattribs={"layer": "TEXT", "height": 250, "insert": (3000, 2000)})
        # 极远飞点（50km 外的一根垃圾线段），测试 caddiagnose 飞点检测
        msp.add_line((50_000_000, 50_000_000), (50_001_000, 50_000_000), dxfattribs={"layer": "MISC_JUNK"})
        doc.saveas(dirty_dxf)

        diag = caddiagnose.diagnose_document(caddiagnose.load_document(dirty_dxf), dirty_dxf)
        outliers = [
            o
            for lay in (diag.get("layouts") or [])
            for o in (lay.get("outliers") or [])
        ]
        check("B1.1 caddiagnose 准确检出 50km 极远飞点（MISC_JUNK）",
              any(o.get("layer") == "MISC_JUNK" for o in outliers),
              True)

        # 指定非标缩写图层提取（并用飞点排除后的 bbox 验证：或直接按图层提取不带 MISC_JUNK）
        dirty_plan_path = root / "dirty_plan.json"
        dirty_ext = _run_extract(
            dirty_dxf,
            dirty_plan_path,
            ["--height", "3000", "--wall-layer", "QT", "--door-layer", "MC", "--room-layer", "FJ", "--force"],
        )
        check("B1.1b 非标缩写图层脏图提取成功",
              (dirty_ext.returncode, dirty_plan_path.is_file()),
              (0, True))
        dirty_plan = json.loads(dirty_plan_path.read_text(encoding="utf-8")) if dirty_plan_path.is_file() else {}
        dirty_walls = dirty_plan.get("walls") or []
        dirty_doors = [o for o in (dirty_plan.get("openings") or []) if o.get("type") == "door"]
        dirty_rooms = dirty_plan.get("rooms") or []
        total_area = round(sum(r.get("area_m2", 0) for r in dirty_rooms), 2)
        check("B1.2 3 倍重复墙线自动去重（4 面墙不翻倍）且忽略退化零长线",
              len(dirty_walls),
              4)
        check("B1.3 两层嵌套门块（OUTER_DOOR→INNER_DOOR）被准确识别且不重复",
              len(dirty_doors),
              1)
        check("B1.4 非标图层 FJ 房间面积准确（6m×4m≈24㎡，不被 50km 飞点破坏）",
              (len(dirty_rooms) == 1, abs(total_area - 24.0) <= 0.5),
              (True, True))

        # B2. 天正自定义类（CLASSES 段含 TCH_WALL / TCH_OPENING / TCH_TEXT）告警验证
        tch_dxf = root / "tianzheng_sim.dxf"
        tdoc = ezdxf.new("R2010")
        tdoc.header["$INSUNITS"] = 4
        tdoc.classes.register(
            [
                ezdxf.entities.DXFClass.new(
                    dxfattribs={
                        "name": "TCH_WALL",
                        "cpp_class_name": "CTchWall",
                        "app_name": "TArch",
                        "flags": 0,
                        "instance_count": 48,
                        "was_a_proxy": 1,
                        "is_an_entity": 1,
                    }
                ),
                ezdxf.entities.DXFClass.new(
                    dxfattribs={
                        "name": "TCH_OPENING",
                        "cpp_class_name": "CTchOpening",
                        "app_name": "TArch",
                        "flags": 0,
                        "instance_count": 19,
                        "was_a_proxy": 1,
                        "is_an_entity": 1,
                    }
                ),
                ezdxf.entities.DXFClass.new(
                    dxfattribs={
                        "name": "TCH_TEXT",
                        "cpp_class_name": "CTchText",
                        "app_name": "TArch",
                        "flags": 0,
                        "instance_count": 62,
                        "was_a_proxy": 1,
                        "is_an_entity": 1,
                    }
                ),
            ]
        )
        tdoc.saveas(tch_dxf)
        reloaded_tch = ezdxf.readfile(str(tch_dxf))
        t_warn = cad_core.tangent_warning(reloaded_tch)
        check("B2.1 检测到天正自定义对象并输出具体类型与数量告警（TCH_WALL/OPENING/TEXT）",
              (bool(t_warn), "墙体" in (t_warn or ""), "门窗洞口" in (t_warn or ""), "48" in (t_warn or "")),
              (True, True, True, True))

        # B3. 同图平铺多图幅（外大框套 3 个子图框：一层平面、二层平面、南立面）
        multi_dxf = root / "multi_frames.dxf"
        mdoc = ezdxf.new("R2010")
        mdoc.header["$INSUNITS"] = 4
        mmsp = mdoc.modelspace()
        # 外大总框（模拟天正外图框）
        mmsp.add_lwpolyline([(-2000, -2000), (45000, -2000), (45000, 14000), (-2000, 14000)], close=True, dxfattribs={"layer": "TK"})

        def draw_frame_box(ox, oy, w, h, title, with_room=True):
            mmsp.add_lwpolyline([(ox, oy), (ox + w, oy), (ox + w, oy + h), (ox, oy + h)], close=True, dxfattribs={"layer": "TK"})
            mmsp.add_text(title, dxfattribs={"layer": "TEXT", "height": 350, "insert": (ox + 1500, oy + 600)})
            if with_room:
                rpts = [(ox + 1500, oy + 2000), (ox + 6500, oy + 2000), (ox + 6500, oy + 6000), (ox + 1500, oy + 6000)]
                for i in range(4):
                    _add_wall_pair(mmsp, rpts[i][0], rpts[i][1], rpts[(i + 1) % 4][0], rpts[(i + 1) % 4][1], 240, layer="WALL")
                mmsp.add_lwpolyline(rpts, close=True, dxfattribs={"layer": "ROOM"})
                mmsp.add_text("客厅", dxfattribs={"layer": "TEXT", "height": 250, "insert": (ox + 3500, oy + 4000)})

        draw_frame_box(0, 0, 12000, 10000, "一层平面图", with_room=True)
        draw_frame_box(15000, 0, 12000, 10000, "二层平面图", with_room=True)
        draw_frame_box(30000, 0, 12000, 10000, "南立面图", with_room=False)
        mdoc.saveas(multi_dxf)

        import plan_frames
        lf_proc = _list_frames_text(multi_dxf)
        m_doc, _m_warns = cad_core.open_document(multi_dxf)
        spec = cad_core.find_layout(m_doc, None)
        collected = cad_core.collect_layout_cached(spec, cad_core.source_cache_key(multi_dxf))
        frames_info = plan_frames.describe_plans(collected, source=multi_dxf)
        kinds = [f.get("kind") for f in frames_info]
        check("B3.1 外框套多子图框正确拆出 3 个图幅并区分平面与立面",
              (lf_proc.returncode == 0, len(frames_info) >= 3, kinds.count("plan") >= 2, "elevation" in kinds),
              (True, True, True, True))

        # 未指定 --frame 时必须拒绝整图混提
        mixed_out = root / "mixed_refused.plan.json"
        refused_proc = _run_extract(multi_dxf, mixed_out, ["--height", "3000", "--force"], expect_fail=True)
        check("B3.2 多平面图幅未指定 --frame 时拒绝混提",
              (refused_proc.returncode != 0, not mixed_out.exists()),
              (True, True))

        # 指定第一个平面图框提取，只能得到 1 个房间（20㎡），绝不串入二层
        f1_frame_id = next((f.get("id", f.get("index", 1)) for f in frames_info if f.get("kind") == "plan"), 1)
        f1_frame_arg = str(f1_frame_id).replace("frame-", "")
        f1_only_path = root / "f1_only.plan.json"
        f1_proc = _run_extract(multi_dxf, f1_only_path, ["--height", "3000", "--frame", f1_frame_arg, "--force"])
        f1_only = json.loads(f1_only_path.read_text(encoding="utf-8")) if f1_proc.returncode == 0 and f1_only_path.is_file() else {}
        f1_area = round(sum(r.get("area_m2", 0) for r in (f1_only.get("rooms") or [])), 2)
        check("B3.3 指定 --frame 仅提取目标图幅，不串入相邻图幅",
              (f1_proc.returncode == 0, len(f1_only.get("rooms") or []) == 1, abs(f1_area - 20.0) <= 0.5),
              (True, True, True))

    TIMINGS.append(("Suite B（脏图层/天正/飞点/多图幅）", time.perf_counter() - t0))


# ==============================================================================
# Suite C: 超大 5 层整楼（B1 + 1F~4F，40 间房，210 洞口）全链路性能与一致性
# ==============================================================================
def _make_large_floor(level: int, height_mm: int, rooms_x: int = 4, rooms_y: int = 2) -> dict:
    """构造单层 8 间房、12+ 面墙、42 个门窗洞口的大型平面（可精确核对面积与洞口数）。"""
    cell_w, cell_h = 5000.0, 4000.0
    total_w = rooms_x * cell_w
    total_h = rooms_y * cell_h
    walls = []
    openings = []
    rooms = []
    wid = 1
    oid = 1

    # 外围 4 面大墙（水平上下各 1 面，左右各 1 面）
    w_bot = {"id": f"W{wid}", "start": [0, 0], "end": [total_w, 0], "thickness": 240, "height": height_mm, "height_source": "storey"}
    walls.append(w_bot); wid += 1
    w_top = {"id": f"W{wid}", "start": [0, total_h], "end": [total_w, total_h], "thickness": 240, "height": height_mm, "height_source": "storey"}
    walls.append(w_top); wid += 1
    w_left = {"id": f"W{wid}", "start": [0, 0], "end": [0, total_h], "thickness": 240, "height": height_mm, "height_source": "storey"}
    walls.append(w_left); wid += 1
    w_right = {"id": f"W{wid}", "start": [total_w, 0], "end": [total_w, total_h], "thickness": 240, "height": height_mm, "height_source": "storey"}
    walls.append(w_right); wid += 1

    # 中间横向隔墙
    w_mid_h = {"id": f"W{wid}", "start": [0, cell_h], "end": [total_w, cell_h], "thickness": 200, "height": height_mm, "height_source": "storey"}
    walls.append(w_mid_h); wid += 1

    # 3 道竖向隔墙
    v_walls = []
    for ix in range(1, rooms_x):
        x = ix * cell_w
        vw = {"id": f"W{wid}", "start": [x, 0], "end": [x, total_h], "thickness": 200, "height": height_mm, "height_source": "storey"}
        walls.append(vw)
        v_walls.append(vw)
        wid += 1

    # 洞口分布（精确 42 个/层）：
    # - 上下外墙各 12 扇窗（每 1600mm 一个，宽 1200mm，留足间距不重叠）→ 24 扇窗
    for w in (w_bot, w_top):
        for k in range(12):
            openings.append({
                "id": f"C{oid}", "type": "window", "wall": w["id"],
                "offset": 400.0 + k * 1600.0, "width": 1200.0, "height": 1500.0, "sill": 900.0,
            })
            oid += 1
    # - 左右外墙各 3 扇窗 → 6 扇窗
    for w in (w_left, w_right):
        for k in range(3):
            openings.append({
                "id": f"C{oid}", "type": "window", "wall": w["id"],
                "offset": 600.0 + k * 2400.0, "width": 1200.0, "height": 1500.0, "sill": 900.0,
            })
            oid += 1
    # - 中间横墙 6 扇平开门 → 6 扇门
    for k in range(6):
        openings.append({
            "id": f"D{oid}", "type": "door", "wall": w_mid_h["id"],
            "offset": 800.0 + k * 3000.0, "width": 900.0, "height": 2100.0, "sill": 0.0, "style": "swing",
        })
        oid += 1
    # - 3 道竖墙各 2 扇门 → 6 扇门（合计 24+6+6+6 = 42 洞口/层）
    for vw in v_walls:
        for k in range(2):
            openings.append({
                "id": f"D{oid}", "type": "door", "wall": vw["id"],
                "offset": 1200.0 + k * 4000.0, "width": 900.0, "height": 2100.0, "sill": 0.0, "style": "swing",
            })
            oid += 1

    # 8 间房（每间 5m×4m=20㎡，含 2 个湿区：厨房、卫生间）
    room_names = ["客厅", "主卧", "次卧A", "书房", "餐厅", "次卧B", "厨房", "卫生间"]
    r_idx = 0
    for iy in range(rooms_y):
        for ix in range(rooms_x):
            x0, y0 = ix * cell_w, iy * cell_h
            rooms.append({
                "id": f"R{r_idx + 1}",
                "name": room_names[r_idx % len(room_names)] if r_idx < len(room_names) else f"{room_names[r_idx % len(room_names)]}{r_idx + 1}",
                "polygon": [[x0, y0], [x0 + cell_w, y0], [x0 + cell_w, y0 + cell_h], [x0, y0 + cell_h]],
                "area_m2": 20.0,
                "confidence": "high",
            })
            r_idx += 1

    return {
        "schema": "design-agent/plan@1",
        "units": "mm",
        "storey": {"level": level, "height": height_mm, "height_source": "user", "height_status": "confirmed"},
        "walls": walls,
        "openings": openings,
        "columns": [],
        "rooms": rooms,
    }


def suite_c_large_5floor_building_e2e():
    print("\n=== 压测 C：5 层整楼（B1 + 1F~4F，40 间房，210 洞口）全链路性能与一致性 ===")
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        rep_dir = root / ".design-agent" / "report"
        plans_dir.mkdir(parents=True)
        rep_dir.mkdir(parents=True)

        floor_specs = [
            (-1, "地下一层", 3600, -3600, "b1.plan.json"),
            (1, "首层", 3300, 0, "f1.plan.json"),
            (2, "二层", 3000, 3300, "f2.plan.json"),
            (3, "三层", 3000, 6300, "f3.plan.json"),
            (4, "四层", 2900, 9300, "f4.plan.json"),
        ]
        floor_paths: dict[int, Path] = {}
        building_floors = []
        for level, fname, h_mm, elev, filename in floor_specs:
            pdoc = _make_large_floor(level, h_mm)
            ppath = plans_dir / filename
            ppath.write_text(json.dumps(pdoc, ensure_ascii=False), encoding="utf-8")
            floor_paths[level] = ppath
            building_floors.append({
                "level": level,
                "name": fname,
                "elevation": elev,
                "height": h_mm,
                "plan_path": str(ppath.resolve()),
                "plan": pdoc,
            })

        b_doc = {
            "schema": "design-agent/building@1",
            "units": "mm",
            "floors": building_floors,
        }
        b_path = plans_dir / "tower5.building.json"
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")

        # C1. 5 层算量 + 报价 + Excel 性能与汇总一致性
        t_q = time.perf_counter()
        prices = {
            "currency": "CNY",
            "items": [
                {"code": "FL-01", "name": "干区地面", "basis": "floor_area_dry", "price": 180, "waste": 0.05},
                {"code": "FL-02", "name": "湿区地面", "basis": "floor_area_wet", "price": 220, "waste": 0.05},
                {"code": "WL-01", "name": "干区墙面乳胶漆", "basis": "wall_area_dry", "price": 65, "waste": 0.03},
                {"code": "WL-02", "name": "湿区墙砖", "basis": "wall_area_wet", "price": 160, "waste": 0.05},
                {"code": "DR-01", "name": "平开门", "basis": "door_swing_count", "price": 1200, "waste": 0.0},
                {"code": "WN-01", "name": "断桥铝窗", "basis": "window_area", "price": 680, "waste": 0.0},
                {"code": "LS-01", "name": "整楼垃圾清运", "basis": "lump_sum", "price": 3000, "waste": 0.0},
            ],
            "fees": [{"name": "管理费", "rate": 0.08}],
        }
        b_res = plan_quantity.compute(b_doc)
        b_quote = plan_quantity.price(b_res, prices)
        qb_xlsx = rep_dir / "quote_building.xlsx"
        plan_quantity.write_xlsx(qb_xlsx, b_path, b_res, b_quote)
        q_elapsed = time.perf_counter() - t_q

        # 5 层 × 8 间 × 20㎡ = 800㎡；5 层 × 42 洞口 = 210（150 窗 + 60 门）
        q_nums = b_res["quantities"]
        check("C1.1 5 层整楼算量精确汇总（40 间房 / 800㎡ / 150 窗 / 60 门 / 5 层独立层高）",
              (q_nums["room_count"], q_nums["floor_area_all"], q_nums["window_count"], q_nums["door_swing_count"],
               b_res["parameters"]["floor_count"], b_res["parameters"]["per_floor_heights"]),
              (40, 800.0, 150, 60, 5, {"-1": 3600, "1": 3300, "2": 3000, "3": 3000, "4": 2900}))
        check("C1.2 5 层算量+报价+Excel 导出耗时 < 3.0s",
              q_elapsed < 3.0,
              True)

        # C2. 5 层限额预算：正常计算 + 空一层必须阻断不得宣称满足预算
        bud_ok = plan_budget.check_budget(b_doc, prices=prices, budget=b_quote["total"] + 10000)
        bud_over = plan_budget.check_budget(b_doc, prices=prices, budget=b_quote["total"] - 50000)
        check("C2.1 5 层整楼限额预算判定准确（达标与超预算）",
              (bud_ok["satisfied"], bud_over["satisfied"], bud_over["gap"] > 0),
              (True, False, True))

        bad_b = copy.deepcopy(b_doc)
        bad_b["floors"][3]["plan"]["rooms"] = []
        bad_b["floors"][3]["plan"]["walls"] = []
        bad_b["floors"][3]["plan"]["openings"] = []
        bud_missing = plan_budget.check_budget(bad_b, prices=prices, budget=b_quote["total"] + 100000)
        check("C2.2 5 层中漏掉三层数据时限额预算拒绝宣称满足预算",
              (bud_missing["satisfied"], bud_missing["ok"], bud_missing["status"] != "satisfied"),
              (False, False, True))

        # C3. 210 洞口同平面级原图一对一配对压测（性能 + 顺序无关性 + 防漏门）
        t_m = time.perf_counter()
        # 构造一个 210 洞口的单层大图做基线配对性能压测
        giant_floor = _make_large_floor(1, 3000, rooms_x=10, rooms_y=5)  # 10*5=50 间
        # 扩充到 210 洞口
        extra_openings = []
        base_walls = giant_floor["walls"]
        oid_counter = 1
        for w in base_walls:
            wlen = math.dist(w["start"], w["end"])
            pos = 300.0
            while pos + 900.0 <= wlen - 300.0 and len(extra_openings) < 210:
                extra_openings.append({
                    "id": f"O{oid_counter}",
                    "type": "door" if oid_counter % 3 == 0 else "window",
                    "wall": w["id"],
                    "offset": pos,
                    "width": 900.0,
                    "height": 1800.0,
                    "sill": 0.0 if oid_counter % 3 == 0 else 900.0,
                })
                pos += 1400.0
                oid_counter += 1
        giant_floor["openings"] = extra_openings
        giant_rev = copy.deepcopy(giant_floor)
        giant_rev["openings"] = list(reversed(giant_rev["openings"]))
        matched_map = plan_original_check._match_openings_one_to_one(
            giant_floor["openings"], giant_rev["openings"], giant_floor, giant_rev, 20
        )
        m_elapsed = time.perf_counter() - t_m
        # 删掉 1 个洞口，把相邻洞口挪过来，必须被严格一对一匹配拦下（最多匹配 209 个）
        giant_missing = copy.deepcopy(giant_floor)
        dropped = giant_missing["openings"].pop(10)
        giant_missing["openings"][10]["offset"] = dropped["offset"]
        miss_map = plan_original_check._match_openings_one_to_one(
            giant_floor["openings"], giant_missing["openings"], giant_floor, giant_missing, 20
        )
        zero_changes = all(not changed for _pi, _kind, changed in matched_map.values())
        check("C3.1 210 洞口逆序严格一对一配对全部通过且耗时 < 1.0s",
              (len(giant_floor["openings"]) == 210, len(matched_map) == 210, zero_changes, m_elapsed < 1.0),
              (True, True, True, True))
        check("C3.2 210 洞口中删一移一（防重复核对漏门）被精准拦截（最多匹配 209 个）",
              len(miss_map) < 210,
              True)

        # C4. 5 层标高联动 + 变更仅改二层（3000→3400）+ 网页汇报/交付验收 + 回滚全闭环
        check("C4.1 初始 5 层（含 B1 负标高）无层间连续性冲突",
              plan_storey.building_elevation_conflicts(b_doc),
              [])
        broken_elev = copy.deepcopy(b_doc)
        broken_elev["floors"][2]["height"] = 3600
        broken_elev["floors"][2]["plan"]["storey"]["height"] = 3600
        for w in broken_elev["floors"][2]["plan"]["walls"]:
            w["height"] = 3600
        check("C4.2 人为抬高二层层高但不改三层标高时检出层间重叠冲突",
              len(plan_storey.building_elevation_conflicts(broken_elev)) > 0,
              True)

        # 建立项目档案 + 各层及整楼工程量/报价 + 网页汇报，跑完整交付 -> 变更 -> 重算 -> 交付 -> 回滚
        prof_path = rep_dir / "project.json"
        f1_path = floor_paths[1]
        prof_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "name": "五层综合楼",
            "plan_file": str(f1_path),
            "plan_sha256": hashlib.sha256(f1_path.read_bytes()).hexdigest(),
            "storey_height_mm": 3300,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")

        def emit_q(src: Path, j_out: Path, x_out: Path):
            d = json.loads(src.read_text(encoding="utf-8"))
            r = plan_quantity.compute(d)
            q = plan_quantity.price(r, prices)
            j_out.write_text(json.dumps({
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(src.resolve()), "planSha256": hashlib.sha256(src.read_bytes()).hexdigest()},
                "parameters": r["parameters"],
                "quantities": r,
                "quote": q,
            }, ensure_ascii=False), encoding="utf-8")
            plan_quantity.write_xlsx(x_out, src, r, q)

        q_files = {}
        for lvl, tag in [(-1, "b1"), (1, "f1"), (2, "f2"), (3, "f3"), (4, "f4")]:
            qj = rep_dir / ("quantity.json" if lvl == 1 else f"quantity_{tag}.json")
            qx = rep_dir / ("quote.xlsx" if lvl == 1 else f"quote_{tag}.xlsx")
            emit_q(floor_paths[lvl], qj, qx)
            q_files[lvl] = (qj, qx)
        qb_json = rep_dir / "quantity_building.json"
        emit_q(b_path, qb_json, qb_xlsx)

        deck_path = rep_dir / "deck.json"
        html_path = rep_dir / "report.html"
        deck_path.write_text(json.dumps({
            "title": "五层综合楼汇报",
            "project_profile": str(prof_path),
            "plan_json": str(f1_path),
            "building_json": str(b_path),
            "quantity_json": str(qb_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        val_errors = validate_web_report.validate(deck_path, html_path)
        html_text = html_path.read_text(encoding="utf-8")
        check("C4.3 5 层离线网页汇报通过 validate_web_report 且展示 5 层明细表",
              (val_errors == [], "800.0 ㎡" in html_text, "地下一层" in html_text, "四层" in html_text),
              (True, True, True, True))

        deliv_init = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("C4.4 5 层全套成果（B1+1F~4F+整楼）首次交付预检通过",
              (deliv_init["ready"], deliv_init["mismatched"], deliv_init["stale"]),
              (True, [], []))

        # 记录变更前 5 层与整楼的原始字节哈希
        orig_hashes = {lvl: hashlib.sha256(p.read_bytes()).hexdigest() for lvl, p in floor_paths.items()}
        orig_b_hash = hashlib.sha256(b_path.read_bytes()).hexdigest()

        # 变更二层层高 3000 -> 3400
        chg = project_change.apply_change(root, prof_path, {"storey_height_mm": 3400, "level": 2}, version_id="v-5f-chg")
        b_after = json.loads(b_path.read_text(encoding="utf-8"))
        elev_map = {fl["level"]: fl["elevation"] for fl in b_after["floors"]}
        deliv_mid = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        mid_stale = {item["path"] for item in deliv_mid["stale"]}
        check("C4.5 变更 2F 3000→3400 精准联动 3F/4F 标高且不动 B1/1F，仅 2F 与整楼标过期",
              (chg["ok"],
               elev_map == {-1: -3600, 1: 0, 2: 3300, 3: 6700, 4: 9700},
               deliv_mid["ready"],
               ".design-agent/report/quantity_f2.json" in mid_stale,
               ".design-agent/report/quantity_building.json" in mid_stale,
               ".design-agent/report/quantity.json" not in mid_stale,
               ".design-agent/report/quantity_b1.json" not in mid_stale,
               ".design-agent/report/quantity_f3.json" not in mid_stale,
               ".design-agent/report/quantity_f4.json" not in mid_stale),
              (True, True, False, True, True, True, True, True, True))

        # 重算 2F + 整楼但尚未重建网页汇报时，deck.json 仍须保持过期拦截
        time.sleep(0.02)
        emit_q(floor_paths[2], *q_files[2])
        emit_q(b_path, qb_json, qb_xlsx)
        deliv_no_html = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("C4.5b 仅重算工程量但未重建 report.html 时 deck.json 仍阻断交付",
              (deliv_no_html["ready"], any(item["path"].endswith("deck.json") for item in deliv_no_html["stale"])),
              (False, True))

        # 再重建网页汇报后交付通过
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        deliv_rebuilt = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("C4.6 仅重算 2F+整楼+汇报后 5 层交付预检通过（无需重算未受影响的 B1/1F/3F/4F）",
              (deliv_rebuilt["ready"], deliv_rebuilt["mismatched"], deliv_rebuilt["stale"]),
              (True, [], []))

        # 回滚变更，验证 5 层 + 整楼原始哈希全部精准还原
        rb = project_change.rollback_change(root, "v-5f-chg")
        restored_hashes = {lvl: hashlib.sha256(p.read_bytes()).hexdigest() for lvl, p in floor_paths.items()}
        restored_b_hash = hashlib.sha256(b_path.read_bytes()).hexdigest()
        check("C4.7 回滚变更后 5 层平面与整楼 building.json 字节哈希 100% 恢复",
              (rb["ok"], restored_hashes == orig_hashes, restored_b_hash == orig_b_hash),
              (True, True, True))

    TIMINGS.append(("Suite C（5 层 210 洞口全链路）", time.perf_counter() - t0))


# ==============================================================================
# Suite D: 多专业机电碰撞（暖通 / 给排水 / 桥架 / 梁 / 洞口 / 跨层立管）
# ==============================================================================
def suite_d_multidiscipline_mep_clash():
    print("\n=== 压测 D：多专业机电碰撞（跨层立管 + 顺序不变性 + 复检闭环 + GLB 导出） ===")
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        rules = ["beam:duct", "pipe:opening", "beam:cable_tray", "beam:pipe"]

        # 初始复杂碰撞模型：含 1F/2F 多专业构件 + 跨层立管 + 零体积擦边构件
        model_v1 = {
            "schema": "design-agent/clash-model@1",
            "levels": [{"id": "1F", "elevation_mm": 0}, {"id": "2F", "elevation_mm": 3300}],
            "components": [
                # 1F 框架梁 + 撞梁暖通风管
                {"id": "B-101", "kind": "beam", "discipline": "structure", "level": "1F",
                 "box": {"min_x": 0, "min_y": 2000, "min_z": 2600, "max_x": 8000, "max_y": 2400, "max_z": 3100}},
                {"id": "D-101", "kind": "duct", "discipline": "hvac", "level": "1F",
                 "box": {"min_x": 3000, "min_y": 0, "min_z": 2700, "max_x": 3600, "max_y": 5000, "max_z": 3000}},
                # 1F 建筑门洞 + 穿门洞给水管
                {"id": "O-101", "kind": "opening", "discipline": "architecture", "level": "1F",
                 "box": {"min_x": 1000, "min_y": 0, "min_z": 0, "max_x": 2000, "max_y": 240, "max_z": 2100}},
                {"id": "P-101", "kind": "pipe", "discipline": "plumbing", "level": "1F",
                 "start": [1500, -500, 1800], "end": [1500, 1000, 1800], "diameter": 120},
                # 2F 梁 + 撞梁桥架
                {"id": "B-201", "kind": "beam", "discipline": "structure", "level": "2F",
                 "box": {"min_x": 0, "min_y": 3000, "min_z": 5800, "max_x": 8000, "max_y": 3350, "max_z": 6300}},
                {"id": "CT-201", "kind": "cable_tray", "discipline": "electrical", "level": "2F",
                 "box": {"min_x": 4500, "min_y": 1000, "min_z": 5900, "max_x": 4900, "max_y": 6000, "max_z": 6050}},
                # 跨层立管：标 1F，竖向贯通 Z=0..6500，穿过 2F 梁 B-201（1F 与 2F 跨层碰撞！）
                {"id": "P-RISER-1", "kind": "pipe", "discipline": "plumbing", "level": "1F",
                 "start": [2000, 3150, 0], "end": [2000, 3150, 6500], "diameter": 160},
                # 紧贴 1F 梁底（max_z == 2600 == B-101.min_z）零体积擦边风管：不得误报碰撞
                {"id": "D-TOUCH-0", "kind": "duct", "discipline": "hvac", "level": "1F",
                 "box": {"min_x": 5000, "min_y": 1000, "min_z": 2300, "max_x": 5500, "max_y": 4000, "max_z": 2600}},
            ],
        }

        rep_v1 = clash_check.check_model(model_v1, rules=rules)
        pairs_v1 = sorted((i["pair"], tuple(sorted(i["components"]))) for i in rep_v1["issues"])
        check("D1.1 初检精确发现 4 处跨专业碰撞（含桥架与跨层立管），零体积擦边不误报",
              (rep_v1["ok"], len(rep_v1["issues"]),
               ("beam/duct", ("B-101", "D-101")) in pairs_v1,
               ("opening/pipe", ("O-101", "P-101")) in pairs_v1,
               ("beam/cable_tray", ("B-201", "CT-201")) in pairs_v1,
               ("beam/pipe", ("B-201", "P-RISER-1")) in pairs_v1,
               all("D-TOUCH-0" not in i["components"] for i in rep_v1["issues"])),
              (False, 4, True, True, True, True, True))

        # D2. 构件数组完全倒序重跑复检：跨层立管碰撞必须稳定归为 existing，不能分裂成 resolved + new！
        model_reordered = copy.deepcopy(model_v1)
        model_reordered["components"] = list(reversed(model_reordered["components"]))
        rep_reordered = clash_check.check_model(model_reordered, rules=rules)
        diff_reordered = clash_check.recheck(rep_reordered, rep_v1)["diff"]
        check("D2.1 构件顺序互换后（含跨楼层立管）复检 100% 归为 existing，不分裂为 resolved+new",
              (len(diff_reordered["new"]), len(diff_reordered["existing"]),
               len(diff_reordered["resolved"]), len(diff_reordered["unverified"])),
              (0, 4, 0, 0))

        # D3. 完整整改复检：
        #   - D-101 压低到梁底以下 -> resolved
        #   - P-101 保持穿门洞 -> existing
        #   - B-201/P-RISER-1 保持 -> existing
        #   - CT-201 直接删掉且不写 deleted_components（模拟漏导出）-> unverified（不能误判 resolved！）
        #   - 新增一根 2F 排烟风管 D-202 撞 B-201 -> new
        model_v2 = copy.deepcopy(model_v1)
        new_comps = []
        for c in model_v2["components"]:
            if c["id"] == "D-101":
                c["box"]["min_z"], c["box"]["max_z"] = 2200, 2500  # 避开 B-101 (2600..3100)
                new_comps.append(c)
            elif c["id"] == "CT-201":
                continue  # 故意漏导出，不标记删除
            else:
                new_comps.append(c)
        new_comps.append({
            "id": "D-202", "kind": "duct", "discipline": "hvac", "level": "2F",
            "box": {"min_x": 6000, "min_y": 2000, "min_z": 5850, "max_x": 6600, "max_y": 5000, "max_z": 6150},
        })
        model_v2["components"] = new_comps
        rep_v2 = clash_check.check_model(model_v2, rules=rules)
        diff_v2 = clash_check.recheck(rep_v2, rep_v1)["diff"]
        check("D3.1 复检精确区分新增(1)/仍存在(2)/已消除(1)/漏导出无法复核(1)",
              (len(diff_v2["new"]), len(diff_v2["existing"]),
               len(diff_v2["resolved"]), len(diff_v2["unverified"])),
              (1, 2, 1, 1))

        # D4. 明确将 CT-201 标记为 deleted=true 后复检 -> 关闭 unverified 转入 resolved，且 GLB 不导出已删构件
        model_v3 = copy.deepcopy(model_v2)
        model_v3["components"].append({
            "id": "CT-201", "kind": "cable_tray", "discipline": "electrical", "level": "2F",
            "deleted": True,
            "box": {"min_x": 4500, "min_y": 1000, "min_z": 5900, "max_x": 4900, "max_y": 6000, "max_z": 6050},
        })
        rep_v3 = clash_check.recheck(clash_check.check_model(model_v3, rules=rules), rep_v1)
        glb_path = root / "mep_v3.glb"
        clash_export_glb.export_clash_model_to_glb(model_v3, report=rep_v3, out_path=glb_path)
        glb_json = _read_glb_json(glb_path)
        da_objects = ((glb_json.get("extras") or {}).get("designAgent") or {}).get("objects") or []
        node_ids = {
            obj.get("component_id") or obj.get("id")
            for obj in da_objects
            if isinstance(obj, dict)
        }
        check("D4.1 明确删除 CT-201 后转入 resolved 且导出 GLB 不包含已删构件",
              (len(rep_v3["diff"]["resolved"]), len(rep_v3["diff"]["unverified"]),
               "CT-201" not in node_ids, "D-202" in node_ids),
              (2, 0, True, True))

        # D5. 缺失几何的构件必须报错并阻断 ok
        model_bad = copy.deepcopy(model_v1)
        model_bad["components"].append({"id": "D-BROKEN", "kind": "duct", "level": "1F"})
        rep_bad = clash_check.check_model(model_bad, rules=rules)
        check("D5.1 缺失几何的机电构件被拦截并记入 incomplete_components",
              (rep_bad["ok"], any(x["id"] == "D-BROKEN" for x in rep_bad["incomplete_components"])),
              (False, True))

    TIMINGS.append(("Suite D（多专业机电碰撞闭环）", time.perf_counter() - t0))


def main() -> int:
    suite_a_diagonal_curved_and_concave_roofs()
    suite_b_dirty_layers_tangent_and_multiframe()
    suite_c_large_5floor_building_e2e()
    suite_d_multidiscipline_mep_clash()

    print("\n================ 压测耗时统计 ================")
    for label, sec in TIMINGS:
        print(f"  ⏱  {label}: {sec:.2f}s")
    print(f"\n总计：通过 {len(PASS)}，失败 {len(FAIL)}")
    if FAIL:
        print("\n失败明细：")
        for name, got, expected in FAIL:
            print(f"  - {name}: got={got!r}, expected={expected!r}")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
