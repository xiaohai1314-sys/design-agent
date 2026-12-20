#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""plan_extract / plan_quantity / plan_codecheck 的基准测试。

用可手算的户型当基准：断言具体数值而不是"跑通即可"。
算量和规范结论会进报价单和正式说明，错了用户很难发现，所以必须有第二套可核对的数。

用法：npm run test:plan   （或 python scripts/test_plan_scripts.py）
"""
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "resources" / "skills" / "cad" / "scripts"
sys.path.insert(0, str(SCRIPTS))
LAYOUT_SCRIPTS = ROOT / "resources" / "skills" / "residential-cad-planlayout" / "scripts"
sys.path.insert(0, str(LAYOUT_SCRIPTS))
REVIT_SCRIPTS = ROOT / "resources" / "skills" / "revit" / "scripts"
sys.path.insert(0, str(REVIT_SCRIPTS))
RHINO_SCRIPTS = ROOT / "resources" / "skills" / "rhino" / "scripts"
sys.path.insert(0, str(RHINO_SCRIPTS))
REPORT_SCRIPTS = ROOT / "resources" / "skills" / "report-pack" / "scripts"
sys.path.insert(0, str(REPORT_SCRIPTS))

import plan_quantity as pq  # noqa: E402
import plan_codecheck as pc  # noqa: E402
import plan_geom as pg  # noqa: E402
import plan_roof as pr  # noqa: E402
import plan_to_layout as ptl  # noqa: E402
import plan_dxf as pdx  # noqa: E402
import plan_to_revit as previt  # noqa: E402
import plan_normalize_for_host as pnh  # noqa: E402
import plan_verify as pv  # noqa: E402
import plan_to_rhino as prhino  # noqa: E402
import pipeline_status as pstat  # noqa: E402

PASS, FAIL = [], []


def check(name, got, want, tol=0.01):
    if isinstance(want, (int, float)) and isinstance(got, (int, float)):
        ok = abs(got - want) <= tol
    else:
        ok = got == want
    (PASS if ok else FAIL).append((name, got, want))
    mark = "✅" if ok else "❌"
    print(f"  {mark} {name}" + ("" if ok else f"：得到 {got!r}，期望 {want!r}"))


def section(title):
    print(f"\n{title}")


# ---------------------------------------------------------------- 基准户型
# 主卧净空 4000×3000，墙厚 200，层高 2800；南墙一樘 900×2100 平开门，北墙一扇 1500×1200 窗（窗台 900）。
# 手算：面积 12.00㎡、周长 14.00m、洞口 1.89+1.80=3.69㎡、墙面 14×2.8-3.69=35.51㎡、
#       踢脚 14.0-0.9=13.10m、墙体积 (4.0+3.0)×2×0.2×2.8-0.378-0.36=7.10m³
def bedroom_plan():
    return {
        "schema": "design-agent/plan@1",
        "bounds": {"width": 4000, "depth": 3000},
        "storey": {"height": 2800},
        "walls": [
            {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 2800},
            {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 2800},
            {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 2800},
            {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 2800},
        ],
        "openings": [
            {"id": "D1", "wall": "W1", "offset": 1500, "width": 900, "height": 2100, "sill": 0, "type": "door", "style": "swing"},
            {"id": "N1", "wall": "W3", "offset": 1000, "width": 1500, "height": 1200, "sill": 900, "type": "window"},
        ],
        "rooms": [
            {"id": "R1", "name": "主卧", "area_m2": 12.0, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}
        ],
    }


# 卫生间净空 2000×1800，无洞口。手算：面积 3.60㎡、周长 7.60m、
# 墙面 7.6×2.8=21.28㎡、踢脚 0（湿区）、防水 3.6+7.6×1.8=17.28㎡
def bathroom_plan():
    return {
        "schema": "design-agent/plan@1",
        "bounds": {"width": 2000, "depth": 1800},
        "storey": {"height": 2800},
        "walls": [
            {"id": "B1", "start": [0, 0], "end": [2000, 0], "thickness": 200, "height": 2800},
            {"id": "B2", "start": [2000, 0], "end": [2000, 1800], "thickness": 200, "height": 2800},
            {"id": "B3", "start": [2000, 1800], "end": [0, 1800], "thickness": 200, "height": 2800},
            {"id": "B4", "start": [0, 1800], "end": [0, 0], "thickness": 200, "height": 2800},
        ],
        "openings": [],
        "rooms": [
            {"id": "R9", "name": "卫生间", "area_m2": 3.6, "polygon": [[0, 0], [2000, 0], [2000, 1800], [0, 1800]]}
        ],
    }


def rules():
    with open(SCRIPTS / "plan_rules.residential.json", encoding="utf-8") as f:
        return json.load(f)


def test_quantity_bedroom():
    section("工程量：主卧（净空 4000×3000，墙厚 200，层高 2800）")
    r = pq.compute(bedroom_plan())
    room = r["rooms"][0]
    q = r["quantities"]
    check("地面面积", room["floor_area"], 12.00)
    check("周长", room["perimeter"], 14.00)
    check("墙面面积（扣门窗洞口）", room["wall_area"], 35.51)
    check("顶棚面积", room["ceiling_area"], 12.00)
    check("踢脚线（扣门洞）", room["skirting_length"], 13.10)
    check("干区防水为 0", room["waterproof_area"], 0.0)
    check("平开门樘数", q["door_swing_count"], 1)
    check("窗面积", q["window_area"], 1.80)
    check("窗樘数", q["window_count"], 1)
    check("墙体体积", q["wall_volume"], 7.10)
    check("房间数", q["room_count"], 1)


def test_quantity_bathroom():
    section("工程量：卫生间（湿区，净空 2000×1800）")
    r = pq.compute(bathroom_plan())
    room = r["rooms"][0]
    check("地面面积", room["floor_area"], 3.60)
    check("墙面面积", room["wall_area"], 21.28)
    check("湿区踢脚线为 0", room["skirting_length"], 0.0)
    check("防水面积（面积+周长×1.8）", room["waterproof_area"], 17.28)
    check("湿区地面合计", r["quantities"]["floor_area_wet"], 3.60)
    check("干区地面合计", r["quantities"]["floor_area_dry"], 0.0)


def test_mixed_wall_heights():
    section("墙面算量：分段限高与洞口归属")
    plan = bedroom_plan()
    plan["openings"] = []

    def quantities(ceiling=None):
        return pq.compute(plan, ceiling_height=ceiling, storey_height=3300)["quantities"]

    check("全高房间无吊顶", quantities()["wall_area_dry"], 46.2)
    check("全高房间有吊顶", quantities(2600)["wall_area_dry"], 36.4)
    plan["walls"][0]["height"] = 1200
    check("单面矮墙无吊顶", quantities()["wall_area_dry"], 37.8)
    check("矮墙保留 1.2m，其余墙限高 2.6m", quantities(2600)["wall_area_dry"], 30.8)
    check("吊顶不截断实体墙", quantities(2600)["wall_volume"], 7.56)
    window = {"id": "N1", "wall": "W3", "offset": 1000, "width": 1000,
              "height": 1800, "sill": 1200, "type": "window"}
    plan["openings"] = [window]
    check("对面全高墙的高窗应扣足 1.8㎡", quantities()["wall_area_dry"], 36.0)
    check("全高墙的高窗按吊顶扣除 1.4㎡", quantities(2600)["wall_area_dry"], 29.4)
    window.update(wall="W1", sill=900)
    check("矮墙上的窗仅扣 0.3㎡", quantities(2600)["wall_area_dry"], 30.5)
    # 同一房间边界由两段方向相反的墙构成，矮墙只覆盖其中 1m。
    plan["openings"] = []
    plan["walls"][0]["end"] = [1000, 0]
    plan["walls"].append({"id": "W5", "start": [4000, 0], "end": [1000, 0],
                          "height": 2800, "thickness": 200})
    check("一边多段墙按覆盖长度分别限高", quantities(2600)["wall_area_dry"], 35.0)
    # 同一长墙跨过房间边界，洞口只有一半在本房间内。
    plan["walls"][-1]["start"] = [5000, 0]
    window.update(wall="W5", offset=500, width=1000, height=1000, sill=900)
    plan["openings"] = [window]
    check("反向墙只扣边界内的半扇窗", quantities(2600)["wall_area_dry"], 34.5)
    plan["openings"] = []
    plan["walls"].pop()
    check("边界只匹配到一部分时提示复核", any("复核" in msg for msg in pq.compute(plan)["assumptions"]), True)


def test_quantity_ceiling_height():
    section("工程量：指定吊顶后净高 2400")
    r = pq.compute(bedroom_plan(), ceiling_height=2400)
    # 墙面 14×2.4-3.69=29.91；洞口高度按 min(高+窗台, 净高)-窗台 计算
    check("墙面面积按净高 2400 计", r["rooms"][0]["wall_area"], 29.91)
    check("说明里标注了净高", "2400" in r["assumptions"][0], True)


def test_height_source_status():
    section("层高来源与确认状态：默认待核、档案确认值优先")
    plan = bedroom_plan()
    plan["storey"] = {"height": 2800, "height_source": "default", "height_status": "pending"}
    default_qty = pq.compute(plan)
    check("默认层高算量标待核", default_qty["parameters"]["storey_height_status"], "pending")
    check("默认层高算量说明", any("默认层高" in msg for msg in default_qty["assumptions"]), True)
    height = next(item for item in pc.check(plan, rules()) if item["item"] == "层高")
    check("默认层高初查只提示", height["status"], "warn")

    confirmed = pq.compute(plan, storey_height=3300, height_status="confirmed", height_source="user")
    check("档案确认层高覆盖平面默认值", confirmed["parameters"]["storey_height"], 3300)
    check("档案确认层高状态", confirmed["parameters"]["storey_height_status"], "confirmed")
    check("确认层高不标待核", any("默认层高" in msg or "待确认层高" in msg for msg in confirmed["assumptions"]), False)
    # 墙面面积与墙体体积必须统一按有效层高 3300 计算：
    # 墙 14×0.2×3.3 - 门 0.9×0.2×2.1 - 窗 1.5×0.2×1.2 = 9.24 - 0.378 - 0.36 = 8.50
    check("确认层高下墙体体积同步按 3300 计", confirmed["quantities"]["wall_volume"], 8.50)
    check("确认层高下墙面面积按 3300 计", confirmed["rooms"][0]["wall_area"], 14.0 * 3.3 - 3.69)
    # 人工单独指定的矮墙不能被统一层高覆盖：W4 高 2700（与平面层高 2800 不同），其余墙 2800 → 3300
    manual = bedroom_plan()
    for wall in manual["walls"]:
        if wall["id"] == "W4":
            wall["height"] = 2700
    manual_qty = pq.compute(manual, storey_height=3300, height_status="confirmed", height_source="user")
    # 8.50 - 3.0×0.2×(3.3-2.7) = 8.14
    check("人工矮墙保留自身高度不被层高覆盖", manual_qty["quantities"]["wall_volume"], 8.14)
    # 矮墙房间墙面面积也按实际墙高 2700 计算：14m × 2.7m = 37.8㎡，不能按统一层高 3300 算成 46.2㎡
    low_room = bedroom_plan()
    for wall in low_room["walls"]:
        wall["height"] = 2700
    low_room["openings"] = []
    low_qty = pq.compute(low_room, storey_height=3300, height_status="confirmed", height_source="user")
    check("矮墙房间墙面面积按实际墙高 2700 计", low_qty["rooms"][0]["wall_area"], 37.8)
    check("矮墙房间墙面面积汇总", low_qty["quantities"]["wall_area_dry"], 37.8)
    check("矮墙房间说明标注实际墙高", any("实际墙高" in msg for msg in low_qty["assumptions"]), True)
    height = next(item for item in pc.check(plan, rules(), storey_height=3300, height_status="confirmed", height_source="user") if item["item"] == "层高")
    check("确认层高初查按覆盖值判定", height["status"], "pass")

    conflict = pq.compute(plan, storey_height=3300, height_status="pending", height_source="user")
    check("冲突未解决时算量标待确认", any("待确认层高" in msg for msg in conflict["assumptions"]), True)
    height = next(item for item in pc.check(plan, rules(), storey_height=3300, height_status="pending", height_source="user") if item["item"] == "层高")
    check("冲突未解决时初查只提示", height["status"], "warn")


def test_script_version_metadata():
    section("脚本产物写入平面版本与层高元数据")
    import hashlib
    import subprocess
    with tempfile.TemporaryDirectory() as tmp:
        plan_path = Path(tmp) / "demo.plan.json"
        plan_path.write_text(json.dumps(bedroom_plan(), ensure_ascii=False), encoding="utf-8")
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()

        q_json = Path(tmp) / "demo.quote.json"
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_quantity.py"), "--plan", str(plan_path), "--out", str(q_json)],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("工程量 JSON 退出码 0", proc.returncode, 0)
        q_data = json.loads(q_json.read_text(encoding="utf-8"))
        check("工程量 JSON 绑定平面路径", Path(q_data["source"]["plan"]).resolve(), plan_path.resolve())
        check("工程量 JSON 绑定平面摘要", q_data["source"]["planSha256"], plan_hash)
        check("工程量 JSON 记录层高参数", q_data["parameters"]["storey_height"], 2800)

        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_codecheck.py"), "--plan", str(plan_path), "--no-image"],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("初查脚本退出码 0/1", proc.returncode in (0, 1), True)
        cc_data = json.loads((Path(tmp) / "demo.codecheck.json").read_text(encoding="utf-8"))
        check("初查 JSON 绑定平面路径", Path(cc_data["plan"]).resolve(), plan_path.resolve())
        check("初查 JSON 绑定平面摘要", cc_data["planSha256"], plan_hash)
        check("初查 JSON 记录层高", cc_data["storeyHeight"], 2800)
        check("初查 JSON 记录层高状态", cc_data["heightStatus"], "confirmed")


def test_missing_python_dependency_message():
    section("缺 Python 依赖时给出可操作提示")
    import cad_core
    saved = sys.modules.get("ezdxf", None)
    had = "ezdxf" in sys.modules
    sys.modules["ezdxf"] = None  # 模拟未安装 ezdxf
    try:
        try:
            cad_core.open_document(ROOT / "resources" / "presets" / "cad-plan-modeling-v1" / "seed" / "plan.dxf")
            check("缺 ezdxf 应报错", False, True)
        except cad_core.CadError as err:
            message = str(err)
            check("缺 ezdxf 提示依赖名", "ezdxf" in message, True)
            check("缺 ezdxf 提示安装命令", "requirements-test.txt" in message, True)
    finally:
        if had:
            sys.modules["ezdxf"] = saved
        else:
            sys.modules.pop("ezdxf", None)


def test_codecheck():
    section("规范初查：主卧 + 900 宽户门（GB 55038-2025）")
    findings = pc.check(bedroom_plan(), rules())
    fails = [f for f in findings if f["status"] == "fail"]
    check("检查项总数", len(findings), 5)
    check("不满足项数", len(fails), 1)
    # 夹具层高 2800：按 GB 55038-2025 第 4.1.2 条层高不应低于 3.00m
    check("不满足的是层高", fails[0]["item"] if fails else None, "层高")
    assumed = bedroom_plan()
    assumed["storey"]["height_source"] = "default"
    height = next(item for item in pc.check(assumed, rules()) if item["item"] == "层高")
    check("默认层高只提示复核", height["status"], "warn")
    check("默认层高算量说明", any("默认层高" in msg for msg in pq.compute(assumed)["assumptions"]), True)
    check("引用条文", fails[0]["clause"] if fails else None, "GB 55038-2025 第 4.1.2 条")
    items = {f["item"]: f["status"] for f in findings}
    check("卧室面积判定", items.get("卧室面积"), "pass")
    check("门洞宽度判定", items.get("门洞宽度"), "pass")
    check("直接采光判定", items.get("直接采光"), "pass")


def test_codecheck_wide_door():
    section("规范初查：层高 3000 + 门宽 1000 后应全部通过")
    plan = bedroom_plan()
    plan["storey"]["height"] = 3000
    plan["openings"][0]["width"] = 1000
    findings = pc.check(plan, rules())
    check("不满足项数", sum(1 for f in findings if f["status"] == "fail"), 0)


def test_codecheck_narrow_door():
    section("规范初查：户门 850 宽应判不满足（GB 55038-2025 户门 0.90m）")
    plan = bedroom_plan()
    plan["storey"]["height"] = 3000
    plan["openings"][0]["width"] = 850
    findings = pc.check(plan, rules())
    fails = [f for f in findings if f["status"] == "fail"]
    check("不满足项数", len(fails), 1)
    check("不满足的是门洞宽度", fails[0]["item"] if fails else None, "门洞宽度")
    check("引用条文", fails[0]["clause"] if fails else None, "GB 55038-2025 第 4.1.14 条")
    check("判定依据含 900mm", "900mm" in (fails[0]["detail"] if fails else ""), True)


def test_codecheck_region_and_mandatory():
    section("规范初查：地区覆盖与强条过滤")
    base = rules()
    base["regions"] = {
        "示例地区": {
            "note": "示例地方覆盖（测试用，非真实地方标准）",
            "height": [{"type": "storey", "min_mm": 2700}],
            "room_area": [{"type": "bedroom", "level": "should"}],
        }
    }
    merged = pc.apply_region(base, "示例地区")
    check("地区覆盖层高限值", {r["type"]: r for r in merged["height"]}["storey"]["min_mm"], 2700)
    check("未覆盖字段保留全国值", {r["type"]: r for r in merged["height"]}["storey"]["clause"], "GB 55038-2025 第 4.1.2 条")
    check("原规则对象不被改动", {r["type"]: r for r in base["height"]}["storey"]["min_mm"], 3000)
    # 夹具层高 2800：全国限值判不满足，示例地区 2700 则通过
    findings = pc.check(bedroom_plan(), merged)
    check("地区覆盖后层高判定", {f["item"]: f["status"] for f in findings}.get("层高"), "pass")
    check("findings 带 level", all("level" in f for f in findings), True)
    # 强条过滤：卧室面积被地区覆盖成 should 后，mandatory_only 不再判它
    mandatory = pc.check(bedroom_plan(), merged, mandatory_only=True)
    check("强条模式不判 should 项", any(f["item"] == "卧室面积" for f in mandatory), False)
    check("强条模式仍判强条项", any(f["item"] == "层高" for f in mandatory), True)
    try:
        pc.apply_region(base, "不存在的地区")
        check("未知地区报错", False, True)
    except ValueError as error:
        check("未知地区报错并列可选地区", "示例地区" in str(error), True)


def test_price():
    section("报价：示例单价表套在主卧工程量上")
    with open(ROOT / "resources" / "presets" / "price-table.sample.json", encoding="utf-8") as f:
        prices = json.load(f)
    quote = pq.price(pq.compute(bedroom_plan()), prices)
    lines = {ln["code"]: ln for ln in quote["lines"]}
    # 手算：地面 12.00×(1+5%)×260 = 3276.00；墙面 35.51×48 = 1704.48；
    #       踢脚 13.10×(1+5%)×55 = 756.53；平开门 1×2200；清运 1×3000
    check("木地板金额", lines["F01"]["amount"], 3276.00, tol=0.01)
    check("墙面乳胶漆金额", lines["W01"]["amount"], 1704.48, tol=0.01)
    check("踢脚线金额", lines["K01"]["amount"], 756.53, tol=0.02)
    check("平开门金额", lines["D01"]["amount"], 2200.00, tol=0.01)
    check("湿区地砖工程量为 0", lines["F02"]["qty"], 0.0)
    check("直接费小计", quote["subtotal"], 13397.01, tol=0.05)
    fees = {f["name"]: f["amount"] for f in quote["fees"]}
    check("管理费 8%", fees.get("管理费"), 1071.76, tol=0.02)
    check("税金 3%", fees.get("税金"), 401.91, tol=0.02)
    check("合计", quote["total"], 14870.68, tol=0.1)
    check("没有缺失的工程量依据", quote["missing"], [])
    for label, extra, complete in (
        ("有单价", {"price": 20}, True), ("缺单价", {}, False),
        ("零价待确认", {"price": 0}, False), ("未知依据", {"price": 3, "basis": "unknown"}, False)
    ):
        sample = pq.price(pq.compute(bedroom_plan()), {"items": [{"name": "材料", **extra}]})
        check(label + "完整性", sample["complete"], complete)
        check(label + "小计提示", "已计价小计" in sample["totalLabel"], not complete)


def test_xlsx():
    section("Excel 输出：三张表、公式与数值")
    try:
        from openpyxl import load_workbook
    except ImportError:
        print("  ⚠️ 没有 openpyxl，跳过 Excel 测试")
        return
    with open(ROOT / "resources" / "presets" / "price-table.sample.json", encoding="utf-8") as f:
        prices = json.load(f)
    result = pq.compute(bedroom_plan())
    quote = pq.price(result, prices)
    with tempfile.TemporaryDirectory() as tmp:
        plan_path = Path(tmp) / "plan.json"
        plan_path.write_text(json.dumps(bedroom_plan(), ensure_ascii=False), encoding="utf-8")
        import hashlib
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        path = os.path.join(tmp, "报价.xlsx")
        pq.write_xlsx(path, str(plan_path), result, quote)
        wb = load_workbook(path)
        check("表数量（含隐藏版本表）", len(wb.sheetnames), 4)
        check("可见表名", [n for n in wb.sheetnames if wb[n].sheet_state == "visible"], ["报价单", "房间明细", "工程量汇总"])
        check("版本表隐藏", wb["_version"].sheet_state, "hidden")
        meta = {row[0].value: row[1].value for row in wb["_version"].iter_rows(min_row=2)}
        check("版本表绑定平面摘要", meta.get("planSha256"), plan_hash)
        check("版本表记录层高", meta.get("storeyHeight"), 2800)
        check("版本表记录层高状态", meta.get("heightStatus"), "confirmed")

        detail = wb["房间明细"]
        check("房间明细首行地面面积", detail["E2"].value, 12.0, tol=0.01)
        check("房间明细首行墙面面积", detail["G2"].value, 35.51, tol=0.01)
        check("房间明细含置信度列", detail["K1"].value, "面积置信度")
        check("房间明细合计行是公式", str(detail["E3"].value).startswith("=SUM("), True)

        quote_ws = wb["报价单"]
        # 报价单顶部有「估算底稿」免责头与表头，首行数据不在 I2；按内容找第一条金额公式
        quote_formula = next(
            (
                str(c.value)
                for row in quote_ws.iter_rows()
                for c in row
                if isinstance(c.value, str) and c.value.startswith("=ROUND(")
            ),
            "",
        )
        check("报价单金额列是公式", quote_formula.startswith("=ROUND("), True)
        check("报价单含合计行", any("合计" in str(c.value) for row in quote_ws.iter_rows() for c in row), True)

        summary = wb["工程量汇总"]
        values = [str(c.value) for row in summary.iter_rows() for c in row if c.value is not None]
        check("汇总含地面合计", any("地面" in v for v in values), True)
        check("汇总含说明", any(v.startswith("说明：") for v in values), True)


def test_extract_two_rooms():
    section("提取：两室带内墙（外墙 200、内墙 200、内门 900）")
    try:
        import ezdxf
    except ImportError:
        print("  ⚠️ 没有 ezdxf，跳过")
        return

    with tempfile.TemporaryDirectory() as tmp:
        dxf_path = os.path.join(tmp, "two.dxf")
        out_path = os.path.join(tmp, "two.json")
        doc = ezdxf.new("R2010")
        doc.units = ezdxf.units.MM
        for name in ("A-WALL", "A-DOOR", "A-ROOM"):
            doc.layers.add(name)
        msp = doc.modelspace()
        # 外墙双线 8000×3000，墙厚 200
        msp.add_lwpolyline([(0, 0), (8000, 0), (8000, 3000), (0, 3000)], close=True, dxfattribs={"layer": "A-WALL"})
        msp.add_lwpolyline([(200, 200), (7800, 200), (7800, 2800), (200, 2800)], close=True, dxfattribs={"layer": "A-WALL"})
        # 内墙在 x=4000，厚 200（两条平行线，应合并成一段墙）
        msp.add_line((4000, 200), (4000, 2800), dxfattribs={"layer": "A-WALL"})
        msp.add_line((4200, 200), (4200, 2800), dxfattribs={"layer": "A-WALL"})
        msp.add_arc((4000, 1500), 900, 0, 90, dxfattribs={"layer": "A-DOOR"})
        msp.add_lwpolyline([(200, 200), (4000, 200), (4000, 2800), (200, 2800)], close=True, dxfattribs={"layer": "A-ROOM"})
        msp.add_lwpolyline([(4200, 200), (7800, 200), (7800, 2800), (4200, 2800)], close=True, dxfattribs={"layer": "A-ROOM"})
        doc.styles.add("CJK", font="simhei.ttf")
        msp.add_text("主卧", height=250, dxfattribs={"layer": "A-ROOM", "style": "CJK"}).set_placement((1800, 1500))
        msp.add_text("客厅", height=250, dxfattribs={"layer": "A-ROOM", "style": "CJK"}).set_placement((5800, 1500))
        doc.saveas(dxf_path)

        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_extract.py"), dxf_path, "--out", out_path],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("plan_extract 退出码", proc.returncode, 0)
        if proc.returncode != 0:
            print(proc.stderr[-800:])
            return
        with open(out_path, encoding="utf-8") as f:
            plan = json.load(f)
        # 两条内墙线应合并为一段墙：4 段外墙 + 1 段内墙
        check("墙体段数（内墙合并）", len(plan["walls"]), 5)
        check("房间数", len(plan["rooms"]), 2)
        areas = {r["name"]: r["area_m2"] for r in plan["rooms"]}
        check("主卧面积 3800×2600", areas.get("主卧"), 9.88)
        check("客厅面积 3600×2600", areas.get("客厅"), 9.36)
        q = pq.compute(plan)["quantities"]
        check("地面合计", q["floor_area_all"], 19.24)


def test_extract_roundtrip():
    section("提取：合成 DXF → plan.json → 算量")
    try:
        import ezdxf  # noqa: F401
    except ImportError:
        print("  ⚠️ 没有 ezdxf，跳过提取测试")
        return
    import ezdxf

    with tempfile.TemporaryDirectory() as tmp:
        dxf_path = os.path.join(tmp, "plan.dxf")
        out_path = os.path.join(tmp, "plan.json")
        doc = ezdxf.new("R2010")
        doc.units = ezdxf.units.MM
        for name in ("A-WALL", "A-DOOR", "A-WIND", "A-ROOM"):
            doc.layers.add(name)
        msp = doc.modelspace()
        # 外墙双线：外框 0..4000 × 0..3000，内框内缩 200
        msp.add_lwpolyline([(0, 0), (4000, 0), (4000, 3000), (0, 3000)], close=True, dxfattribs={"layer": "A-WALL"})
        msp.add_lwpolyline([(200, 200), (3800, 200), (3800, 2800), (200, 2800)], close=True, dxfattribs={"layer": "A-WALL"})
        msp.add_arc((1500, 200), 900, 0, 90, dxfattribs={"layer": "A-DOOR"})
        msp.add_line((1500, 200), (1500, 1100), dxfattribs={"layer": "A-DOOR"})
        msp.add_line((1000, 2800), (2500, 2800), dxfattribs={"layer": "A-WIND"})
        msp.add_line((1000, 3000), (2500, 3000), dxfattribs={"layer": "A-WIND"})
        msp.add_lwpolyline([(200, 200), (3800, 200), (3800, 2800), (200, 2800)], close=True, dxfattribs={"layer": "A-ROOM"})
        doc.styles.add("CJK", font="simhei.ttf")
        msp.add_text("主卧", height=250, dxfattribs={"layer": "A-ROOM", "style": "CJK"}).set_placement((1800, 1500))
        doc.saveas(dxf_path)

        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_extract.py"), dxf_path, "--out", out_path],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        if proc.returncode != 0:
            check("plan_extract 退出码", proc.returncode, 0)
            print(proc.stderr[-800:])
            return
        with open(out_path, encoding="utf-8") as f:
            plan = json.load(f)
        check("墙体段数", len(plan["walls"]), 4)
        check("门数", sum(1 for o in plan["openings"] if o["type"] == "door"), 1)
        check("窗数", sum(1 for o in plan["openings"] if o["type"] == "window"), 1)
        check("房间数", len(plan["rooms"]), 1)
        # 内净空 3600×2600 = 9.36㎡
        check("房间面积", plan["rooms"][0]["area_m2"], 9.36)
        check("闭合轮廓线的房间置信度高", plan["rooms"][0].get("confidence"), "high")
        q = pq.compute(plan)["quantities"]
        check("提取后地面合计", q["floor_area_all"], 9.36)


def test_extract_multi_frame():
    section("分幅：一张图两个图框，必须用 --frame 选一个")
    try:
        import ezdxf
    except ImportError:
        print("  ⚠️ 没有 ezdxf，跳过")
        return

    with tempfile.TemporaryDirectory() as tmp:
        dxf_path = os.path.join(tmp, "two_frames.dxf")
        doc = ezdxf.new("R2010")
        doc.units = ezdxf.units.MM
        for name in ("A-WALL", "PUB_TEXT"):
            doc.layers.add(name)
        doc.styles.add("CJK", font="simhei.ttf")
        msp = doc.modelspace()
        # 两个同尺寸图框，各放一间 4000×3000 的房
        for offset, title in ((0, "一层平面图"), (20000, "二层平面图")):
            msp.add_lwpolyline(
                [(offset, 0), (offset + 10000, 0), (offset + 10000, 8000), (offset, 8000)],
                close=True,
                dxfattribs={"layer": "0"},
            )
            msp.add_lwpolyline(
                [
                    (offset + 1000, 1000),
                    (offset + 5000, 1000),
                    (offset + 5000, 4000),
                    (offset + 1000, 4000),
                ],
                close=True,
                dxfattribs={"layer": "A-WALL"},
            )
            # 墙厚 200：内外两条闭合多段线配对成墙段
            msp.add_lwpolyline(
                [
                    (offset + 1200, 1200),
                    (offset + 4800, 1200),
                    (offset + 4800, 3800),
                    (offset + 1200, 3800),
                ],
                close=True,
                dxfattribs={"layer": "A-WALL"},
            )
            msp.add_text(
                title, height=400, dxfattribs={"layer": "PUB_TEXT", "style": "CJK"}
            ).set_placement((offset + 4000, 7000))
        doc.saveas(dxf_path)

        def run(*extra):
            return subprocess.run(
                [sys.executable, str(SCRIPTS / "plan_extract.py"), dxf_path, *extra],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )

        listed = run("--list-plans")
        check("列图框退出码", listed.returncode, 0)
        check("列出两个图框", "共 2 个图框" in listed.stdout, True)
        check("图名含一层平面图", "一层平面图" in listed.stdout, True)
        check("图框清单标注图种", "[平面]" in listed.stdout, True)
        check("图框清单标注楼层", "楼层 1F" in listed.stdout and "楼层 2F" in listed.stdout, True)

        blocked = run("--out", os.path.join(tmp, "all.json"))
        check("不选图框时拒绝提取", blocked.returncode != 0, True)
        check("拒绝时提示用 --frame", "--frame" in (blocked.stdout + blocked.stderr), True)
        check(
            "拒绝时说明未自动选择原因",
            "未自动选择：存在 2 个平面图框" in (blocked.stdout + blocked.stderr),
            True,
        )

        out_path = os.path.join(tmp, "frame1.json")
        picked = run("--frame", "1", "--out", out_path)
        check("按图框提取退出码", picked.returncode, 0)
        if picked.returncode == 0:
            with open(out_path, encoding="utf-8") as f:
                plan = json.load(f)
            check("只提取第一个图框：宽 4000", plan["bounds"]["width"], 4000, tol=1)
            check("只提取第一个图框：深 3000", plan["bounds"]["depth"], 3000, tol=1)


        for text in msp.query("TEXT"):
            if text.dxf.text == "二层平面图":
                text.dxf.text = "南立面图"
        dxf_path = os.path.join(tmp, "mixed.dxf")
        doc.saveas(dxf_path)
        auto_out = os.path.join(tmp, "auto.json")
        auto = run("--out", auto_out)
        check("一张平面加一张立面自动选框", auto.returncode, 0)
        if auto.returncode == 0:
            picked_plan = json.loads(Path(auto_out).read_text(encoding="utf8"))
            check("自动选框保留来源", picked_plan["source"]["frame"], "model:frame-1")
            check("自动选框没有合并立面", picked_plan["bounds"]["width"], 4000, tol=1)
        import plan_frames
        check("未知图框不自动选", plan_frames.single_plan_frame([
            {"label": "首层平面图", "frame": "frame-1"}, {"label": "", "frame": "frame-2"}]), None)


def test_frame_metadata():
    section("图框元数据：图种 / 楼层 / 修订号 / 选择理由")
    import plan_frames

    check("一层平面图图种", plan_frames.frame_kind("一层平面图"), "plan")
    check("南立面图图种", plan_frames.frame_kind("南立面图"), "elevation")
    check("门窗表图种", plan_frames.frame_kind("门窗表"), "note")
    check("一层平面图楼层", plan_frames.frame_level("一层平面图"), "1F")
    check("十一层平面图楼层", plan_frames.frame_level("十一层平面图"), "11F")
    check("地下一层平面图楼层", plan_frames.frame_level("地下一层平面图"), "B1")
    check("负二层平面图楼层", plan_frames.frame_level("负二层平面图"), "B2")
    check("首层平面图楼层", plan_frames.frame_level("首层平面图"), "1F")
    check("屋顶层平面图楼层", plan_frames.frame_level("屋顶层平面图"), "屋顶层")
    check("标准层平面图楼层", plan_frames.frame_level("标准层平面图"), "标准层")
    check("2F 平面图楼层", plan_frames.frame_level("2F平面图"), "2F")
    check("B1 平面图楼层", plan_frames.frame_level("B1平面图"), "B1")
    check("无楼层线索返回空", plan_frames.frame_level("平面图"), None)
    check("修订号：修订A", plan_frames.frame_revision("一层平面图 修订A"), "A")
    check("修订号：Rev.B", plan_frames.frame_revision("二层平面图 Rev.B"), "B")
    check("修订号：第2版", plan_frames.frame_revision("一层平面图 第2版"), "2")
    check("修订号：A版", plan_frames.frame_revision("一层平面图 A版"), "A")
    check("修订号：V1.2", plan_frames.frame_revision("一层平面图 V1.2"), "V1.2")
    check("无修订号返回空", plan_frames.frame_revision("一层平面图"), None)

    inline_meta = plan_frames.frame_title_meta([0, 0, 4000, 2000], [
        {"text": "图号：建施-01", "anchor": (100, 1800), "height": 100},
        {"text": "比例 1：100", "anchor": (100, 1600), "height": 100},
        {"text": "出图日期 2026-12-17", "anchor": (100, 1400), "height": 100},
    ])
    check("图签图号", inline_meta["drawing_no"], "建施-01")
    check("图签比例", inline_meta["scale"], "1:100")
    check("图签日期", inline_meta["date"], "2026-12-17")
    adjacent_meta = plan_frames.frame_title_meta([0, 0, 4000, 2000], [
        {"text": "图号", "anchor": (100, 1800), "height": 100},
        {"text": "建施-02", "anchor": (400, 1800), "height": 100},
        {"text": "比例", "anchor": (100, 1600), "height": 100},
        {"text": "1:50", "anchor": (400, 1600), "height": 100},
        {"text": "日期", "anchor": (100, 1400), "height": 100},
        {"text": "2026年1月5日", "anchor": (400, 1400), "height": 100},
    ])
    check("相邻单元格图号", adjacent_meta["drawing_no"], "建施-02")
    check("相邻单元格比例", adjacent_meta["scale"], "1:50")
    check("相邻单元格日期", adjacent_meta["date"], "2026-01-05")
    fallback_meta = plan_frames.frame_title_meta([0, 0, 4000, 2000], [
        {"text": "1:200", "anchor": (100, 1800), "height": 100},
        {"text": "2026.3", "anchor": (100, 1600), "height": 100},
    ])
    check("无标签时比例回退", fallback_meta["scale"], "1:200")
    check("无标签时日期回退", fallback_meta["date"], "2026-03")
    check("无图号时留空", fallback_meta["drawing_no"], None)

    plans = [
        {"frame": "frame-1", "label": "一层平面图 修订A", "floor": "1F", "revision": "A"},
        {"frame": "frame-2", "label": "南立面图"},
    ]
    frame, reason = plan_frames.select_plan_frame(plans)
    check("唯一平面自动选", frame, "frame-1")
    check("选择理由含楼层与修订", "楼层 1F" in reason and "修订 A" in reason, True)
    check("单平面兼容接口", plan_frames.single_plan_frame(plans), "frame-1")
    frame, reason = plan_frames.select_plan_frame([
        {"frame": "frame-1", "label": "一层平面图"},
        {"frame": "frame-2", "label": "二层平面图"},
    ])
    check("多平面不自动选", frame, None)
    check("多平面理由", "2 个平面图框" in reason, True)
    frame, reason = plan_frames.select_plan_frame([
        {"frame": "frame-1", "label": "一层平面图"},
        {"frame": "frame-2", "label": ""},
    ])
    check("未知图框不自动选", frame, None)
    check("未知图框理由", "未知图框" in reason, True)
    check("空图框清单理由", plan_frames.select_plan_frame([])[1], "未识别到图框")

    listing = plan_frames.format_plan_list([
        {
            "index": 1,
            "frame": "frame-1",
            "label": "一层平面图 修订A",
            "kind": "plan",
            "floor": "1F",
            "revision": "A",
            "size": [10000.0, 8000.0],
            "texts": 3,
            "source": "D:/项目/施工图.dxf",
            "auto_selected": True,
            "selection_reason": "唯一图种为平面且无未知图框（楼层 1F，修订 A）",
        }
    ])
    check("清单显示来源", "来源：D:/项目/施工图.dxf" in listing, True)
    check("清单显示图种与楼层修订", "[平面]" in listing and "楼层 1F" in listing and "修订 A" in listing, True)
    check("清单显示自动选择理由", "自动选择：唯一图种为平面且无未知图框" in listing, True)


def test_drawing_catalog():
    section("图纸目录：多文件扫描、内容去重、图框元数据与选择理由")
    try:
        import ezdxf
    except ImportError:
        print("  ⚠️ 没有 ezdxf，跳过")
        return
    import plan_catalog

    def make_sheet(path, titles, metas=None):
        doc = ezdxf.new("R2010")
        doc.units = ezdxf.units.MM
        msp = doc.modelspace()
        for index, title in enumerate(titles):
            offset = index * 20000
            msp.add_lwpolyline(
                [(offset, 0), (offset + 10000, 0), (offset + 10000, 8000), (offset, 8000)],
                close=True,
                dxfattribs={"layer": "0"},
            )
            msp.add_text(title, height=400, dxfattribs={"layer": "TITLE"}).set_placement((offset + 3000, 7000))
            if metas and index < len(metas) and metas[index]:
                y = 6000
                for line in metas[index]:
                    msp.add_text(line, height=200, dxfattribs={"layer": "TITLE"}).set_placement((offset + 500, y))
                    y -= 300
        doc.saveas(str(path))

    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "项目图纸"
        folder.mkdir()
        multi = folder / "multi.dxf"
        make_sheet(
            multi,
            ["一层平面图", "二层平面图", "南立面图", "门窗表"],
            metas=[
                ["图号：建施-01", "比例 1:100", "日期 2026-12-17"],
                ["图号：建施-02", "比例 1:100", "日期 2026-12-17"],
                None,
                None,
            ],
        )
        single = folder / "single.dxf"
        make_sheet(
            single,
            ["一层平面图 修订A", "南立面图"],
            metas=[["图号：建施-03", "比例 1:50", "日期 2026-12-17"], None],
        )
        (folder / "zz_copy_of_single.dxf").write_bytes(single.read_bytes())
        bad = folder / "bad.dxf"
        bad.write_text("not a dxf", encoding="utf-8")

        catalog = plan_catalog.collect_catalog([folder])
        check("目录 schema", catalog["schema"], "design-agent/drawing-catalog@1")
        check("发现 4 个图纸文件", catalog["summary"]["files_found"], 4)
        check("按内容去重后 3 个文件", catalog["summary"]["files_unique"], 3)
        check("重复文件被记录", len(catalog["summary"]["duplicates"]), 1)
        check("重复文件指向原件", catalog["summary"]["duplicates"][0]["duplicate_of"], str(single.resolve()))
        check("读取失败被记录", len(catalog["summary"]["errors"]), 1)
        by_name = {entry["name"]: entry for entry in catalog["files"]}
        check("重复文件不再列图框", by_name["zz_copy_of_single.dxf"]["frames"], [])
        check("读取失败文件带错误", bool(by_name["bad.dxf"]["error"]), True)
        multi_frames = by_name["multi.dxf"]["frames"]
        check("多图框文件列出 4 个图框", len(multi_frames), 4)
        check(
            "图框图种与楼层",
            [(frame["kind"], frame["floor"]) for frame in multi_frames],
            [("plan", "1F"), ("plan", "2F"), ("elevation", None), ("note", None)],
        )
        check(
            "图框带图号比例日期",
            (multi_frames[0]["drawing_no"], multi_frames[0]["scale"], multi_frames[0]["date"]),
            ("建施-01", "1:100", "2026-12-17"),
        )
        check("多平面不自动选择", by_name["multi.dxf"]["selection"]["frame"], None)
        check("多平面给出原因", "2 个平面图框" in by_name["multi.dxf"]["selection"]["reason"], True)
        single_frames = by_name["single.dxf"]["frames"]
        check("单平面图框带修订号", single_frames[0]["revision"], "A")
        check(
            "单平面图框带图号与比例",
            (single_frames[0]["drawing_no"], single_frames[0]["scale"]),
            ("建施-03", "1:50"),
        )
        check("单平面自动选择", by_name["single.dxf"]["selection"]["frame"], single_frames[0]["frame"])
        check("自动选择理由含修订", "修订 A" in by_name["single.dxf"]["selection"]["reason"], True)
        check(
            "图种汇总",
            catalog["summary"]["by_kind"],
            {"plan": 3, "elevation": 2, "note": 1, "unknown": 0},
        )
        text = plan_catalog.format_catalog(catalog)
        check("文本目录含标题", "图纸目录" in text, True)
        check("文本目录含楼层与修订", "楼层 1F" in text and "修订 A" in text, True)
        check("文本目录含图号比例日期", "图号 建施-01" in text and "比例 1:100" in text and "日期 2026-12-17" in text, True)
        check("文本目录含去重与失败说明", "重复文件" in text and "读取失败" in text, True)

        out_path = Path(tmp) / "catalog.json"
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_catalog.py"), str(folder), "--out", str(out_path), "--json"],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("目录命令行退出码", proc.returncode, 0)
        if proc.returncode == 0:
            saved = json.loads(out_path.read_text(encoding="utf-8"))
            check("命令行输出 JSON 目录", saved["schema"], "design-agent/drawing-catalog@1")
            check("命令行结果与函数一致", saved["summary"]["frames"], catalog["summary"]["frames"])


def test_opening_schedule():
    section("门窗表：解析与平面洞口逐项核对")
    import plan_schedule

    texts = [
        {"text": "门窗表", "anchor": (0, 1000), "height": 400},
        {"text": "编号", "anchor": (0, 800), "height": 200},
        {"text": "洞口尺寸", "anchor": (1000, 800), "height": 200},
        {"text": "数量", "anchor": (2000, 800), "height": 200},
        {"text": "M0921", "anchor": (0, 600), "height": 200},
        {"text": "900×2100", "anchor": (1000, 600), "height": 200},
        {"text": "1", "anchor": (2000, 600), "height": 200},
        {"text": "C1515", "anchor": (0, 400), "height": 200},
        {"text": "1500×1500", "anchor": (1000, 400), "height": 200},
        {"text": "2", "anchor": (2000, 400), "height": 200},
        {"text": "C1212", "anchor": (0, 200), "height": 200},
        {"text": "1200×1200", "anchor": (1000, 200), "height": 200},
        {"text": "1", "anchor": (2000, 200), "height": 200},
    ]
    entries = plan_schedule.parse_schedule_texts(texts)
    check("解析门窗表条目数", len(entries), 3)
    check(
        "解析门编号与尺寸",
        (entries[0]["code"], entries[0]["width"], entries[0]["height"], entries[0]["count"]),
        ("M0921", 900, 2100, 1),
    )
    check("解析窗数量", (entries[1]["code"], entries[1]["count"]), ("C1515", 2))
    cells = plan_schedule.parse_schedule_texts([
        {"text": "PC1815", "anchor": (0, 200), "height": 200},
        {"text": "1800", "anchor": (1000, 200), "height": 200},
        {"text": "1500", "anchor": (1400, 200), "height": 200},
        {"text": "2", "anchor": (2000, 200), "height": 200},
    ])
    check(
        "解析分列尺寸",
        (cells[0]["code"], cells[0]["width"], cells[0]["height"], cells[0]["count"]),
        ("PC1815", 1800, 1500, 2),
    )

    plan = {
        "schema": "design-agent/plan@1",
        "level": 1,
        "walls": [{"id": "W1", "start": [0, 0], "end": [10000, 0], "thickness": 200, "height": 2800}],
        "openings": [
            {"id": "D1", "type": "door", "code": "M0921", "wall": "W1", "offset": 1000, "width": 900, "height": 2100, "sill": 0},
            {"id": "O1", "type": "window", "code": "C1515", "wall": "W1", "offset": 3000, "width": 1500, "height": 1500, "sill": 900},
            {"id": "O2", "type": "window", "code": "C1815", "wall": "W1", "offset": 6000, "width": 1800, "height": 1500, "sill": 900},
        ],
        "rooms": [],
    }
    report = plan_schedule.compare_openings(plan, entries, source="x.dxf")
    kinds = {issue["kind"] for issue in report["issues"]}
    check("门窗表核对不通过", report["ok"], False)
    check("检出数量不符", "count_mismatch" in kinds, True)
    check("检出表外洞口", "not_in_schedule" in kinds, True)
    check(
        "检出漏项",
        any(issue["kind"] == "missing_in_plan" and issue["code"] == "C1212" for issue in report["issues"]),
        True,
    )
    check("证据带平面与门窗表来源", all(any(s["kind"] == "plan" for s in item["sources"]) for item in report["evidence"]), True)

    size_plan = {
        "schema": "design-agent/plan@1",
        "level": 1,
        "walls": [{"id": "W1", "start": [0, 0], "end": [10000, 0], "thickness": 200, "height": 2800}],
        "openings": [
            {"id": "O1", "type": "window", "code": "C1515", "wall": "W1", "offset": 3000, "width": 1500, "height": 1500, "sill": 900},
        ],
        "rooms": [],
    }
    size_report = plan_schedule.compare_openings(
        size_plan, [{"code": "C1515", "width": 1800, "height": 1500, "count": 1}], source="x.dxf"
    )
    check("检出尺寸不符", any(issue["kind"] == "size_mismatch" for issue in size_report["issues"]), True)

    # 整楼门窗表：总数先汇总，不得逐层套用
    building = {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": 1, "plan": {
                "schema": "design-agent/plan@1", "level": 1,
                "openings": [{"id": "O1", "type": "window", "code": "C1215", "wall": "W1", "offset": 1000, "width": 1200, "height": 1500, "sill": 900}],
                "rooms": [],
            }},
            {"level": 2, "plan": {
                "schema": "design-agent/plan@1", "level": 2,
                "openings": [{"id": "O1", "type": "window", "code": "C1215", "wall": "W1", "offset": 1000, "width": 1200, "height": 1500, "sill": 900}],
                "rooms": [],
            }},
        ],
    }
    whole = plan_schedule.compare_openings(
        building, [{"code": "C1215", "width": 1200, "height": 1500, "count": 2}], source="x.dxf"
    )
    check("整楼表按汇总数量核对通过", whole["ok"], True)
    check("整楼表不逐层误报数量", [issue for issue in whole["issues"] if issue["kind"] == "count_mismatch"], [])
    check("整楼表范围标记", (whole["schedule_scope"], whole["summary"]["scope"]), ("building", "building"))
    check("整楼表证据覆盖两层", [item["floor"] for item in whole["evidence"]], ["1", "2"])
    whole_wrong = plan_schedule.compare_openings(
        building, [{"code": "C1215", "width": 1200, "height": 1500, "count": 3}], source="x.dxf"
    )
    whole_errors = [issue for issue in whole_wrong["issues"] if issue["kind"] == "count_mismatch"]
    check("整楼表总数不符只报一条", len(whole_errors), 1)
    check("整楼表数量问题归属整楼", whole_errors[0]["floor"], "整楼")

    # 分层表：条目带楼层时只核对对应楼层
    floor_entries = [
        {"code": "C1215", "width": 1200, "height": 1500, "count": 1, "floor": 1},
        {"code": "C1215", "width": 1200, "height": 1500, "count": 1, "floor": 2},
    ]
    by_floor = plan_schedule.compare_openings(building, floor_entries, source="x.dxf")
    check("分层表逐层核对通过", by_floor["ok"], True)
    check("分层表范围标记", by_floor["schedule_scope"], "floor")
    wrong_floor = plan_schedule.compare_openings(
        building, [{"code": "C1215", "width": 1200, "height": 1500, "count": 2, "floor": 1}], source="x.dxf"
    )
    floor_issues = [issue for issue in wrong_floor["issues"] if issue["kind"] == "count_mismatch"]
    check("分层表只报指定楼层", [issue["floor"] for issue in floor_issues], ["1"])

    # 解析「楼层」列并写入条目
    floor_texts = [
        {"text": "门窗表", "anchor": (0, 1000), "height": 400},
        {"text": "编号", "anchor": (0, 800), "height": 200},
        {"text": "洞口尺寸", "anchor": (1000, 800), "height": 200},
        {"text": "数量", "anchor": (2000, 800), "height": 200},
        {"text": "楼层", "anchor": (3000, 800), "height": 200},
        {"text": "C1215", "anchor": (0, 600), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 600), "height": 200},
        {"text": "1", "anchor": (2000, 600), "height": 200},
        {"text": "1F", "anchor": (3000, 600), "height": 200},
        {"text": "C1215", "anchor": (0, 400), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 400), "height": 200},
        {"text": "1", "anchor": (2000, 400), "height": 200},
        {"text": "2F", "anchor": (3000, 400), "height": 200},
    ]
    floor_parsed = plan_schedule.parse_schedule_texts(floor_texts, frame_label="门窗表")
    check("解析楼层列", [item.get("floor") for item in floor_parsed], [1, 2])
    parsed_compare = plan_schedule.compare_openings(building, floor_parsed, source="x.dxf")
    check("解析出的分层表核对通过", (parsed_compare["ok"], parsed_compare["schedule_scope"]), (True, "floor"))

    # 地下一层不能被识别成地上一层；数量列不能被楼层等数字列抢走
    check("地下楼层图名解析为负楼层", plan_schedule._scope_from_label("地下一层门窗表"), ("floor", -1))
    basement_texts = [
        {"text": "地下一层门窗表", "anchor": (0, 1000), "height": 400},
        {"text": "编号", "anchor": (0, 800), "height": 200},
        {"text": "洞口尺寸", "anchor": (1000, 800), "height": 200},
        {"text": "数量", "anchor": (2000, 800), "height": 200},
        {"text": "C1215", "anchor": (0, 600), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 600), "height": 200},
        {"text": "5", "anchor": (2000, 600), "height": 200},
    ]
    basement_entries = plan_schedule.parse_schedule_texts(basement_texts, frame_label="地下一层门窗表")
    check("地下一层图名写入负楼层", basement_entries[0].get("floor"), -1)
    check("地下层门窗数量识别为 5", basement_entries[0].get("count"), 5)

    column_texts = [
        {"text": "门窗表", "anchor": (0, 1000), "height": 400},
        {"text": "编号", "anchor": (0, 800), "height": 200},
        {"text": "洞口尺寸", "anchor": (1000, 800), "height": 200},
        {"text": "楼层", "anchor": (2000, 800), "height": 200},
        {"text": "数量", "anchor": (3000, 800), "height": 200},
        {"text": "C1215", "anchor": (0, 600), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 600), "height": 200},
        {"text": "地下一层", "anchor": (2000, 600), "height": 200},
        {"text": "5", "anchor": (3000, 600), "height": 200},
        {"text": "C1215", "anchor": (0, 400), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 400), "height": 200},
        {"text": "2", "anchor": (2000, 400), "height": 200},
        {"text": "5", "anchor": (3000, 400), "height": 200},
    ]
    column_entries = plan_schedule.parse_schedule_texts(column_texts, frame_label="门窗表")
    check("楼层列识别地下一层与二层", [item.get("floor") for item in column_entries], [-1, 2])
    check("数量列取 5 而不是楼层数字 2", [item.get("count") for item in column_entries], [5, 5])
    basement_building = {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": -1, "plan": {"schema": "design-agent/plan@1", "level": -1, "openings": [
                {"id": "O1", "type": "window", "code": "C1215", "wall": "W1", "offset": 1000, "width": 1200, "height": 1500, "sill": 900}
            ], "rooms": []}},
            {"level": 2, "plan": {"schema": "design-agent/plan@1", "level": 2, "openings": [
                {"id": "O1", "type": "window", "code": "C1215", "wall": "W1", "offset": 1000, "width": 1200, "height": 1500, "sill": 900}
            ], "rooms": []}},
        ],
    }
    basement_compare = plan_schedule.compare_openings(
        basement_building, [dict(item, count=1) for item in column_entries], source="x.dxf"
    )
    check("地下一层与二层分层表核对通过", (basement_compare["ok"], basement_compare["schedule_scope"]), (True, "floor"))

    # 范围未明：给出确认提示，不按每层套用
    unknown = plan_schedule.compare_openings(
        building, [{"code": "C1215", "width": 1200, "height": 1500, "count": 2, "scope": "unknown"}], source="x.dxf"
    )
    check("范围未明标记待确认", (unknown["needs_confirmation"], unknown["summary"]["needs_confirmation"]), (True, True))
    check("范围未明范围标记", unknown["schedule_scope"], "unknown")
    check("范围未明提示确认", any(issue["kind"] == "schedule_scope_unknown" and issue["severity"] == "warning" for issue in unknown["issues"]), True)
    check("范围未明不产生数量误报", [issue for issue in unknown["issues"] if issue["kind"] == "count_mismatch"], [])
    missing_floor = plan_schedule.compare_openings(
        building, [{"code": "C1215", "width": 1200, "height": 1500, "count": 1, "floor": 99}], source="x.dxf"
    )
    check("指定楼层不存在时提示确认", any(issue["kind"] == "schedule_floor_not_found" for issue in missing_floor["issues"]), True)
    check("指定楼层不存在不误报漏项", [issue for issue in missing_floor["issues"] if issue["kind"] == "missing_in_plan"], [])

    # B1层 / 首层 / 1~3层范围识别
    check("B1层图名解析为负楼层", plan_schedule._scope_from_label("B1层门窗表"), ("floor", -1))
    check("B1层规范化为 -1", plan_schedule._normalize_floor("B1层"), -1)
    check("首层图名解析为首层", plan_schedule._scope_from_label("首层门窗表"), ("floor", 1))
    check("1~3层图名解析为楼层范围", plan_schedule._scope_from_label("1~3层门窗表"), ("floor_range", [1, 2, 3]))

    def schedule_for(label, count=1):
        return [
            {"text": label, "anchor": (0, 1000), "height": 400},
            {"text": "编号", "anchor": (0, 800), "height": 200},
            {"text": "洞口尺寸", "anchor": (1000, 800), "height": 200},
            {"text": "数量", "anchor": (2000, 800), "height": 200},
            {"text": "C1215", "anchor": (0, 600), "height": 200},
            {"text": "1200×1500", "anchor": (1000, 600), "height": 200},
            {"text": str(count), "anchor": (2000, 600), "height": 200},
        ]

    b1_entries = plan_schedule.parse_schedule_texts(schedule_for("B1层门窗表"), frame_label="B1层门窗表")
    check("B1层图名写入条目楼层", (b1_entries[0].get("floor"), b1_entries[0].get("count")), (-1, 1))
    first_entries = plan_schedule.parse_schedule_texts(schedule_for("首层门窗表"), frame_label="首层门窗表")
    check("首层图名写入条目楼层", (first_entries[0].get("floor"), first_entries[0].get("count")), (1, 1))
    range_entries = plan_schedule.parse_schedule_texts(schedule_for("1~3层门窗表", count=3), frame_label="1~3层门窗表")
    check(
        "1~3层图名写入楼层范围",
        (range_entries[0].get("scope"), range_entries[0].get("floors"), range_entries[0].get("floor_range"), range_entries[0].get("count")),
        ("floor_range", [1, 2, 3], [1, 3], 3),
    )
    range_building = {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": level, "plan": {"schema": "design-agent/plan@1", "level": level, "openings": [
                {"id": "O1", "type": "window", "code": "C1215", "wall": "W1", "offset": 1000,
                 "width": 1200, "height": 1500, "sill": 900}
            ], "rooms": []}}
            for level in (1, 2, 3, 4)
        ],
    }
    range_compare = plan_schedule.compare_openings(range_building, range_entries, source="x.dxf")
    check("1~3层范围表按范围内合计数量核对通过", (range_compare["ok"], range_compare["schedule_scope"]), (True, "floor_range"))
    check("1~3层范围表不检查范围外楼层", [issue for issue in range_compare["issues"] if issue["kind"] == "not_in_schedule"], [])
    check("1~3层范围表证据覆盖 1~3 层", [item["floor"] for item in range_compare["evidence"]], ["1", "2", "3"])
    wrong_range_entries = plan_schedule.parse_schedule_texts(schedule_for("1~3层门窗表", count=2), frame_label="1~3层门窗表")
    wrong_range = plan_schedule.compare_openings(range_building, wrong_range_entries, source="x.dxf")
    range_count_issues = [issue for issue in wrong_range["issues"] if issue["kind"] == "count_mismatch"]
    check("1~3层范围表合计数量不符只报一条", len(range_count_issues), 1)
    check("1~3层范围表合计数量问题归属范围", range_count_issues[0]["floor"], "1~3层")

    # 楼层列直接写 B1层 / 首层 / 1~3层
    range_column_texts = [
        {"text": "门窗表", "anchor": (0, 1000), "height": 400},
        {"text": "编号", "anchor": (0, 800), "height": 200},
        {"text": "洞口尺寸", "anchor": (1000, 800), "height": 200},
        {"text": "楼层", "anchor": (2000, 800), "height": 200},
        {"text": "数量", "anchor": (3000, 800), "height": 200},
        {"text": "C1215", "anchor": (0, 600), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 600), "height": 200},
        {"text": "B1层", "anchor": (2000, 600), "height": 200},
        {"text": "1", "anchor": (3000, 600), "height": 200},
        {"text": "C1215", "anchor": (0, 400), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 400), "height": 200},
        {"text": "首层", "anchor": (2000, 400), "height": 200},
        {"text": "1", "anchor": (3000, 400), "height": 200},
        {"text": "C1215", "anchor": (0, 200), "height": 200},
        {"text": "1200×1500", "anchor": (1000, 200), "height": 200},
        {"text": "1~3层", "anchor": (2000, 200), "height": 200},
        {"text": "1", "anchor": (3000, 200), "height": 200},
    ]
    range_column_entries = plan_schedule.parse_schedule_texts(range_column_texts, frame_label="门窗表")
    check("楼层列识别 B1层/首层", [item.get("floor") for item in range_column_entries[:2]], [-1, 1])
    check("楼层列识别 1~3层范围", (range_column_entries[2].get("scope"), range_column_entries[2].get("floors")), ("floor_range", [1, 2, 3]))
    check("楼层列数量列不被楼层数字抢占", [item.get("count") for item in range_column_entries], [1, 1, 1])

    # 楼号不能被误当成层号
    check("1号楼三层图名解析为三层", plan_schedule._scope_from_label("1号楼三层门窗表"), ("floor", 3))
    check("1号楼图名无楼层信息", plan_schedule._scope_from_label("1号楼门窗表"), (None, None))
    check("3号楼1~3层图名解析为范围", plan_schedule._scope_from_label("3号楼1~3层门窗表"), ("floor_range", [1, 2, 3]))
    building_label_entries = plan_schedule.parse_schedule_texts(
        schedule_for("1号楼三层门窗表", count=1), frame_label="1号楼三层门窗表"
    )
    check("1号楼三层门窗表写入三层", building_label_entries[0].get("floor"), 3)
    number_vs_floor_building = {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": 1, "plan": {"schema": "design-agent/plan@1", "level": 1, "openings": [
                {"id": "O1", "type": "window", "code": "C1111", "wall": "W1", "offset": 1000,
                 "width": 1100, "height": 1100, "sill": 900}
            ], "rooms": []}},
            {"level": 3, "plan": {"schema": "design-agent/plan@1", "level": 3, "openings": [
                {"id": "O1", "type": "window", "code": "C1215", "wall": "W1", "offset": 1000,
                 "width": 1200, "height": 1500, "sill": 900}
            ], "rooms": []}},
        ],
    }
    building_label_compare = plan_schedule.compare_openings(
        number_vs_floor_building, building_label_entries, source="x.dxf"
    )
    check("1号楼三层门窗表核对三层通过", (building_label_compare["ok"], building_label_compare["schedule_scope"]), (True, "floor"))
    check("1号楼三层门窗表不误报一层", [issue for issue in building_label_compare["issues"] if issue["floor"] == "1"], [])

    # 楼号区间、图号区间不能被当作楼层范围
    check("1-3号楼三层图名解析为三层", plan_schedule._scope_from_label("1-3号楼三层门窗表"), ("floor", 3))
    check("1#-3#楼三层图名解析为三层", plan_schedule._scope_from_label("1#-3#楼三层门窗表"), ("floor", 3))
    check("建施02-05 三层图名解析为三层", plan_schedule._scope_from_label("建施02-05 三层门窗表"), ("floor", 3))
    check("A-01-03 三层图名解析为三层", plan_schedule._scope_from_label("A-01-03 三层门窗表"), ("floor", 3))
    check("2号楼1~3层图名解析为范围", plan_schedule._scope_from_label("2号楼1~3层门窗表"), ("floor_range", [1, 2, 3]))
    range_vs_building = {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": level, "plan": {"schema": "design-agent/plan@1", "level": level, "openings": [
                {"id": "O%d" % index, "type": "window", "code": "C1215", "wall": "W1", "offset": 1000 + index * 1500,
                 "width": 1200, "height": 1500, "sill": 900}
                for index in range(2 if level == 3 else 1)
            ], "rooms": []}}
            for level in (1, 2, 3, 4, 5)
        ],
    }
    for title, count, expected_ok in (
        ("1-3号楼三层门窗表", 2, True),
        ("1-3号楼三层门窗表", 4, False),
        ("建施02-05 三层门窗表", 2, True),
        ("1~3层门窗表", 4, True),
    ):
        texts = [
            {"anchor": [i * 1500, y], "text": value, "height": 200}
            for y, values in ((1000, ["编号", "尺寸", "数量"]), (0, ["C1215", "1200x1500", str(count)]))
            for i, value in enumerate(values)
        ]
        entries = plan_schedule.parse_schedule_texts(texts, frame_label=title)
        result = plan_schedule.compare_openings(range_vs_building, entries)
        if title.endswith("三层门窗表"):
            check("楼号/图号区间不覆盖实际楼层：%s（数量 %d）" % (title, count),
                  (entries[0].get("floor"), entries[0].get("scope"), result["ok"],
                   [item["floor"] for item in result["evidence"]]),
                  (3, None, expected_ok, ["3", "3"]))
        else:
            check("真实楼层范围仍按范围内合计核对：%s（数量 %d）" % (title, count),
                  (entries[0].get("scope"), result["ok"], len(result["evidence"])),
                  ("floor_range", expected_ok, 4))


def test_original_check():
    section("原图独立核对：漏窗、重叠洞口与人工修改")
    from unittest import mock
    import plan_original_check

    baseline = {
        "openings": [
            {"id": "O1", "type": "window", "code": "C1515", "wall": "W1", "offset": 1000, "width": 1500, "height": 1500, "sill": 900},
            {"id": "O2", "type": "door", "code": "M0921", "wall": "W1", "offset": 4000, "width": 900, "height": 2100, "sill": 0},
        ]
    }
    base_plan = {
        "schema": "design-agent/plan@1",
        "source": {"file": str(Path(__file__).resolve()), "frame": "frame-1"},
        "walls": [{"id": "W1", "start": [0, 0], "end": [10000, 0], "thickness": 200, "height": 2800}],
        "openings": [
            {"id": "O1", "type": "window", "code": "C1515", "wall": "W1", "offset": 1000, "width": 1500, "height": 1500, "sill": 900},
            {"id": "O2", "type": "door", "code": "M0921", "wall": "W1", "offset": 4000, "width": 900, "height": 2100, "sill": 0},
        ],
        "rooms": [],
    }
    with mock.patch.object(plan_original_check, "_extract_baseline", return_value=baseline):
        ok_report = plan_original_check.check_plan(base_plan)
        check("原图一致时通过", ok_report["ok"], True)

        deleted = json.loads(json.dumps(base_plan))
        deleted["openings"] = [opening for opening in deleted["openings"] if opening["id"] != "O1"]
        missing_report = plan_original_check.check_plan(deleted)
        check("删掉一扇窗被检出", missing_report["ok"], False)
        missing_issue = next((issue for issue in missing_report["issues"] if issue["kind"] == "missing_opening"), None)
        check("漏窗定位到墙段与编号", (missing_issue or {}).get("wall"), "W1")
        check("漏窗编号", (missing_issue or {}).get("code"), "C1515")

        overlap = json.loads(json.dumps(base_plan))
        overlap["openings"].append(
            {"id": "O3", "type": "window", "code": "C1815", "wall": "W1", "offset": 4200, "width": 1800, "height": 1500, "sill": 900}
        )
        overlap_report = plan_original_check.check_plan(overlap)
        check("重叠洞口被检出", any(issue["kind"] == "overlapping_openings" for issue in overlap_report["issues"]), True)

        manual = json.loads(json.dumps(base_plan))
        manual["review"] = {"status": "confirmed", "count": 1}
        manual["openings"].append(
            {"id": "O4", "type": "window", "code": "C1212", "wall": "W1", "offset": 7000, "width": 1200, "height": 1200, "sill": 900, "manual": True}
        )
        manual_report = plan_original_check.check_plan(manual)
        check("已确认的人工新增不算错误", manual_report["ok"], True)
        check("人工新增记为 info", any(issue["kind"] == "manual_opening_addition" and issue["severity"] == "info" for issue in manual_report["issues"]), True)

    no_source = dict(base_plan)
    no_source.pop("source")
    skipped = plan_original_check.check_plan(no_source)
    check("无原图来源时跳过", (skipped["ok"], bool(skipped.get("skipped"))), (True, True))
    check("无来源不阻断且标为不适用", (skipped.get("status"), skipped.get("blocking")), ("not_applicable", False))

    moved = json.loads(json.dumps(base_plan))
    moved["source"]["file"] = str(Path(tempfile.gettempdir()) / "design-agent-moved-away.dxf")
    moved_report = plan_original_check.check_plan(moved)
    check("原图移动后不再静默通过", (moved_report["ok"], moved_report["status"]), (False, "unverified"))
    check("原图缺失标为阻断", moved_report.get("blocking"), True)
    check("原图缺失原因", moved_report["issues"][0].get("reason"), "source_missing")
    moved_data = plan_original_check.check_data(moved)
    check("汇总报告标记未核对楼层", moved_data.get("status"), "unverified")
    check("汇总报告保留未核对原因", moved_data["unverified"][0].get("reason"), "source_missing")

    with mock.patch.object(plan_original_check, "_extract_baseline", side_effect=PermissionError("denied")):
        unreadable = plan_original_check.check_plan(base_plan)
        check("原图读取失败被阻断", (unreadable["ok"], unreadable["issues"][0].get("reason")), (False, "source_unreadable"))
    with mock.patch.object(plan_original_check, "_extract_baseline", side_effect=subprocess.TimeoutExpired("plan_extract", 1)):
        timed_out = plan_original_check.check_plan(base_plan)
        check("原图重新提取超时被阻断", (timed_out["ok"], timed_out["issues"][0].get("reason")), (False, "extraction_timeout"))
    with mock.patch.object(plan_original_check, "_extract_baseline", return_value=baseline):
        restored = plan_original_check.check_plan(base_plan)
        check("恢复原图后复验通过", (restored["ok"], restored["status"]), (True, "passed"))


def test_project_change():
    section("设计变更联动：影响分析、版本备份与回滚")
    import project_change

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        report_dir = root / ".design-agent" / "report"
        plans_dir.mkdir(parents=True)
        report_dir.mkdir(parents=True)
        profile_path = root / ".design-agent" / "project.json"
        profile_path.write_text(
            json.dumps(
                {
                    "schema": "design-agent/project@1",
                    "storey_height_mm": 3000,
                    "storey_height_source": "user",
                    "storey_height_status": "confirmed",
                    "materials": [{"item": "外墙", "spec": "石材"}],
                    "schemes": [{"id": "S1", "name": "方案一", "render_images": ["render.png"]}],
                    "decisions": [],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        (root / "render.png").write_bytes(b"png")
        plan = {
            "schema": "design-agent/plan@1",
            "storey": {"height": 3000},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [6000, 0], "thickness": 200, "height": 3000},
                {"id": "W2", "start": [0, 0], "end": [0, 4000], "thickness": 200, "height": 1200},
            ],
            "openings": [],
            "rooms": [],
        }
        plan_path = plans_dir / "plan.plan.json"
        plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        (report_dir / "quantity.json").write_text(json.dumps({"storey_height": 3000}), encoding="utf-8")
        (report_dir / "deck.json").write_text(json.dumps({"project_profile": str(profile_path)}), encoding="utf-8")
        (report_dir / "方案汇报.html").write_text("<html></html>", encoding="utf-8")

        preview = project_change.compute_impact(root, profile_path, {"storey_height_mm": 3900})
        kinds = {entry["kind"] for entry in preview["affected"]}
        check("预览不修改档案", json.loads(profile_path.read_text(encoding="utf-8"))["storey_height_mm"], 3000)
        check(
            "影响包含档案/平面/工程量/汇报/效果图",
            {"profile", "plan", "quantity", "report", "render"} <= kinds,
            True,
        )
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_test")
        check("应用成功", applied["ok"], True)
        updated_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check("档案层高已更新", updated_profile["storey_height_mm"], 3900)
        check("记录变更决策", any("3900" in decision["text"] for decision in updated_profile["decisions"]), True)
        updated_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        check("平面层高已更新", updated_plan["storey"]["height"], 3900)
        check("统一层高墙随层高更新", updated_plan["walls"][0]["height"], 3900)
        check("矮墙高度保留", updated_plan["walls"][1]["height"], 1200)
        check("旧成果标记过期", any("deck.json" in item for item in applied["stale"]), True)

        rolled = project_change.rollback_change(root, "v_test")
        check("回滚成功", rolled["ok"], True)
        check("回滚恢复档案层高", json.loads(profile_path.read_text(encoding="utf-8"))["storey_height_mm"], 3000)
        check("回滚恢复平面层高", json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"], 3000)
        check("回滚恢复矮墙", json.loads(plan_path.read_text(encoding="utf-8"))["walls"][1]["height"], 1200)

        material = project_change.apply_change(
            root, profile_path, {"material_change": {"from": "石材", "to": "铝板"}}, version_id="v_mat"
        )
        check("材料变更应用成功", material["ok"], True)
        updated_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check(
            "材料变更写入档案",
            any("铝板" in str(item.get("spec")) for item in updated_profile["materials"]),
            True,
        )
        check("材料变更标记效果图过期", any("render.png" in item for item in material["stale"]), True)

    section("设计变更联动：绑定活动构建、历史版本隔离与零匹配报错")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        old_dir = root / ".design-agent" / "plans" / "build-old"
        cur_dir = root / ".design-agent" / "plans" / "build-current"
        old_dir.mkdir(parents=True)
        cur_dir.mkdir(parents=True)
        profile_path = root / ".design-agent" / "project.json"
        old_plan = {
            "schema": "design-agent/plan@1", "level": 3,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [6000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [],
        }
        cur_plan = {
            "schema": "design-agent/plan@1", "level": 3,
            "storey": {"height": 3300},
            "walls": [{"id": "W1", "start": [0, 0], "end": [6000, 0], "thickness": 200, "height": 3300}],
            "openings": [], "rooms": [],
        }
        old_path = old_dir / "L3.plan.json"
        cur_path = cur_dir / "L3.plan.json"
        old_path.write_text(json.dumps(old_plan, ensure_ascii=False), encoding="utf-8")
        cur_path.write_text(json.dumps(cur_plan, ensure_ascii=False), encoding="utf-8")
        old_text = old_path.read_text(encoding="utf-8")
        old_hash = project_change._sha256(old_path)
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3300,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
            "plan_file": str(cur_path),
            "plan_sha256": project_change._sha256(cur_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")

        applied = project_change.apply_change(
            root, profile_path, {"storey_height_mm": 3900, "level": 3}, version_id="v_active"
        )
        check("活动构建变更成功", applied["ok"], True)
        check("当前版平面更新", json.loads(cur_path.read_text(encoding="utf-8"))["storey"]["height"], 3900)
        check("当前版通高墙更新", json.loads(cur_path.read_text(encoding="utf-8"))["walls"][0]["height"], 3900)
        check("历史版内容未被改写", old_path.read_text(encoding="utf-8"), old_text)
        check("历史版哈希保持不变", project_change._sha256(old_path), old_hash)
        check("仅当前版平面列入 modified", [item["path"] for item in applied["modified"] if item.get("kind") == "plan"], [".design-agent/plans/build-current/L3.plan.json"])
        updated_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check("档案平面哈希同步为新版", updated_profile.get("plan_sha256"), project_change._sha256(cur_path))

        missing_level = project_change.apply_change(
            root, profile_path, {"storey_height_mm": 4000, "level": 99}, version_id="v_missing"
        )
        check("不存在的楼层被拒绝", missing_level["ok"], False)
        check("不存在楼层给出明确提示", any("99" in item for item in missing_level["errors"]), True)
        check("零匹配不生成版本记录", (root / ".design-agent" / "versions" / "v_missing").exists(), False)
        check("零匹配不改当前版", json.loads(cur_path.read_text(encoding="utf-8"))["storey"]["height"], 3900)
        check("零匹配不改历史版", old_path.read_text(encoding="utf-8"), old_text)

        rolled = project_change.rollback_change(root, "v_active")
        check("活动构建回滚成功", rolled["ok"], True)
        check("回滚恢复当前版层高", json.loads(cur_path.read_text(encoding="utf-8"))["storey"]["height"], 3300)
        check("回滚后历史版仍不变", old_path.read_text(encoding="utf-8"), old_text)

        # 未绑定 plan_file 且存在多个构建目录：报歧义，不猜活动构建
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "storey_height_mm": 3300,
            "storey_height_source": "user", "storey_height_status": "confirmed", "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        ambiguous = project_change.compute_impact(root, profile_path, {"storey_height_mm": 3900, "level": 3})
        check("多构建目录未绑定时报歧义", ambiguous["ok"], False)
        check("歧义提示绑定 plan_file", any("plan_file" in item for item in ambiguous["errors"]), True)

    section("设计变更联动：同目录备选方案隔离、连续回滚与指定楼层档案同步")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        profile_path = root / ".design-agent" / "project.json"
        cur_path = plans_dir / "plan.plan.json"
        alt_path = plans_dir / "alt.plan.json"
        base = {
            "schema": "design-agent/plan@1", "level": 3,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [6000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [],
        }
        cur_path.write_text(json.dumps(base, ensure_ascii=False), encoding="utf-8")
        alt_path.write_text(json.dumps(base, ensure_ascii=False), encoding="utf-8")
        alt_before = alt_path.read_text(encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
            "plan_file": str(cur_path.resolve()),
            "plan_sha256": project_change._sha256(cur_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        applied = project_change.apply_change(
            root, profile_path, {"storey_height_mm": 3900, "level": 3}, version_id="v_sibling"
        )
        check("同目录备选方案变更成功", applied["ok"], True)
        check("同目录备选方案不被改写", alt_path.read_text(encoding="utf-8"), alt_before)
        check(
            "同目录备选方案不列入影响/修改",
            (
                [item["path"] for item in applied["affected"] if item.get("kind") == "plan"],
                [item["path"] for item in applied["modified"] if item.get("kind") == "plan"],
            ),
            ([".design-agent/plans/plan.plan.json"], [".design-agent/plans/plan.plan.json"]),
        )
        synced_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check("指定楼层修改同步档案层高", synced_profile.get("storey_height_mm"), 3900.0)
        check(
            "指定楼层修改同步档案确认状态",
            (synced_profile.get("storey_height_source"), synced_profile.get("storey_height_status")),
            ("user", "confirmed"),
        )
        check("指定楼层修改同步档案平面哈希", synced_profile.get("plan_sha256"), project_change._sha256(cur_path))

    # 指定楼层修改后重新算量应能通过交付中心平面阶段
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        report_dir = root / ".design-agent" / "report"
        report_dir.mkdir(parents=True)
        plan_path = report_dir / "plan.json"
        plan = {
            "schema": "design-agent/plan@1", "level": 3,
            "storey": {"height": 3300},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3300}],
            "openings": [],
            "rooms": [{"id": "R1", "name": "卧室", "area_m2": 12.0, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }
        plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        profile_path = report_dir / "project.json"
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3300,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()),
            "plan_sha256": project_change._sha256(plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        applied = project_change.apply_change(
            root, profile_path, {"storey_height_mm": 3900, "level": 3}, version_id="v_level"
        )
        check("指定楼层变更应用成功", applied["ok"], True)
        import pipeline_status as pstat
        inspected = pstat.inspect(report_dir, plan_path, profile_path)
        stage2 = next(stage for stage in inspected["stages"] if stage["stage"] == 2)
        check("指定楼层修改后交付中心平面阶段通过", stage2["done"], True)
        check("指定楼层修改后交付中心层高不再待确认", "待确认" not in stage2["hint"], True)

    # 连续两次回滚：无论撤销顺序，最终恢复到最初版本
    for order in (("v1", "v2"), ("v2", "v1")):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            plans_dir.mkdir(parents=True)
            plan_path = plans_dir / "plan.plan.json"
            profile_path = root / ".design-agent" / "project.json"
            plan_path.write_text(json.dumps({
                "schema": "design-agent/plan@1", "level": 1,
                "storey": {"height": 3000},
                "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
                "openings": [], "rooms": [],
            }, ensure_ascii=False), encoding="utf-8")
            profile_path.write_text(json.dumps({
                "schema": "design-agent/project@1",
                "storey_height_mm": 3000,
                "storey_height_source": "user",
                "storey_height_status": "confirmed",
                "plan_file": str(plan_path.resolve()),
                "plan_sha256": project_change._sha256(plan_path),
                "decisions": [],
            }, ensure_ascii=False), encoding="utf-8")
            project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v1")
            project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, version_id="v2")
            first = project_change.rollback_change(root, order[0])
            second = project_change.rollback_change(root, order[1])
            check(
                "连续回滚两版后平面恢复初始层高（%s→%s）" % order,
                json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"],
                3000.0,
            )
            check(
                "连续回滚两版后档案恢复初始层高（%s→%s）" % order,
                json.loads(profile_path.read_text(encoding="utf-8"))["storey_height_mm"],
                3000.0,
            )
            check("连续回滚均成功（%s→%s）" % order, (first["ok"], second["ok"]), (True, True))


    section("设计变更联动：回滚保留变更后的人工编辑")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [],
            "rooms": [{"id": "R1", "name": "客厅", "area_m2": 12.0, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "name": "原始项目名",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "storey_height_plan_mm": 3000,
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_manual")
        check("人工编辑前变更成功", applied["ok"], True)
        edited_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        edited_plan["rooms"][0]["name"] = "客厅（人工改名）"
        plan_path.write_text(json.dumps(edited_plan, ensure_ascii=False), encoding="utf-8")
        edited_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        edited_profile["name"] = "人工修改后的项目名"
        profile_path.write_text(json.dumps(edited_profile, ensure_ascii=False), encoding="utf-8")
        rolled = project_change.rollback_change(root, "v_manual")
        check("人工编辑后回滚成功", rolled["ok"], True)
        rolled_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        rolled_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check("回滚恢复层高但保留人工房间名", (rolled_plan["storey"]["height"], rolled_plan["rooms"][0]["name"]), (3000.0, "客厅（人工改名）"))
        check("回滚恢复层高但保留人工项目名", (rolled_profile["storey_height_mm"], rolled_profile["name"]), (3000.0, "人工修改后的项目名"))
        check("回滚撤销版本决策但保留档案有效", any("3900" in str(d.get("text")) for d in rolled_profile.get("decisions") or []), False)
        check("回滚恢复版本删除的档案字段", rolled_profile.get("storey_height_plan_mm"), 3000)
        check("回滚后档案平面哈希与保留人工编辑的平面一致", rolled_profile.get("plan_sha256"), project_change._sha256(plan_path))
        check("回滚提示保留人工编辑", any("人工编辑" in item for item in rolled.get("warnings") or []), True)

        # 多版本 + 人工编辑：先回滚旧版本不覆盖后续版本与人工编辑，再回滚新版本保留人工编辑
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_m1")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, version_id="v_m2")
        plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
        plan_data["rooms"][0]["name"] = "多版本人工房间名"
        plan_path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
        profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
        profile_data["name"] = "多版本人工项目名"
        profile_path.write_text(json.dumps(profile_data, ensure_ascii=False), encoding="utf-8")
        older = project_change.rollback_change(root, "v_m1")
        check("旧版本回滚不覆盖后续版本层高与人工编辑",
              (json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"],
               json.loads(plan_path.read_text(encoding="utf-8"))["rooms"][0]["name"]), (4200.0, "多版本人工房间名"))
        check("旧版本回滚保留人工项目名", json.loads(profile_path.read_text(encoding="utf-8"))["name"], "多版本人工项目名")
        newer = project_change.rollback_change(root, "v_m2")
        check("新版本回滚恢复初始层高并保留人工编辑",
              (json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"],
               json.loads(plan_path.read_text(encoding="utf-8"))["rooms"][0]["name"],
               json.loads(profile_path.read_text(encoding="utf-8"))["storey_height_mm"],
               json.loads(profile_path.read_text(encoding="utf-8"))["name"]),
              (3000.0, "多版本人工房间名", 3000.0, "多版本人工项目名"))
        check("多版本回滚均成功", (older["ok"], newer["ok"]), (True, True))

    section("设计变更联动：无关整楼文件不纳入活动构建")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        profile_path = root / ".design-agent" / "project.json"
        active_path = plans_dir / "plan.plan.json"
        candidate_path = plans_dir / "alt.plan.json"
        base = {
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [],
        }
        candidate = json.loads(json.dumps(base))
        candidate["storey"]["height"] = 3100
        active_path.write_text(json.dumps(base, ensure_ascii=False), encoding="utf-8")
        candidate_path.write_text(json.dumps(candidate, ensure_ascii=False), encoding="utf-8")
        unrelated_building = {
            "schema": "design-agent/building@1",
            "source": {"file": "alt.dxf", "levels": [{"level": 1, "frame": "frame-1"}]},
            "storey": {"height": 3100},
            "floors": [{"level": 1, "name": "备选一层", "frame": "frame-1", "height": 3100,
                        "plan_path": str(candidate_path.resolve()), "plan": candidate}],
        }
        unrelated_path = plans_dir / "alt.building.json"
        unrelated_text = json.dumps(unrelated_building, ensure_ascii=False)
        unrelated_path.write_text(unrelated_text, encoding="utf-8")
        candidate_text = candidate_path.read_text(encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "storey_height_mm": 3000,
            "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(active_path.resolve()), "plan_sha256": project_change._sha256(active_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_unrelated")
        check("存在无关整楼时变更成功", applied["ok"], True)
        check("活动平面被更新", json.loads(active_path.read_text(encoding="utf-8"))["storey"]["height"], 3900.0)
        check("无关整楼不被修改", unrelated_path.read_text(encoding="utf-8"), unrelated_text)
        check("无关整楼的备选平面不被修改", candidate_path.read_text(encoding="utf-8"), candidate_text)
        check("无关整楼不列入 modified", [item["path"] for item in applied["modified"] if item.get("kind") == "building"], [])

    section("设计变更联动：真实 DXF 整楼与单层平面同步及档案重锁")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        dxf = root / "真实图纸.dxf"
        dxf.write_text("dxf", encoding="utf-8")
        profile_path = root / ".design-agent" / "project.json"

        def make_plan(frame, offset=0.0, level=None):
            plan = {
                "schema": "design-agent/plan@1",
                "source": {"file": str(dxf.resolve()), "frame": frame},
                "storey": {"height": 3000, "height_source": "plan", "height_status": "confirmed"},
                "bounds": {"width": 4000, "depth": 3000},
                "walls": [{"id": "W1", "start": [offset, 0], "end": [offset + 4000, 0], "thickness": 200, "height": 3000}],
                "openings": [],
                "rooms": [{"id": "R1", "name": "房间", "area_m2": 12.0, "polygon": [[offset, 0], [offset + 4000, 0], [offset + 4000, 3000], [offset, 3000]]}],
            }
            if level is not None:
                plan["level"] = level
            return plan

        plan1 = make_plan("frame-1")
        plan2 = make_plan("frame-2", offset=100.0)
        plan1_path = plans_dir / "house.frame-1.plan.json"
        plan2_path = plans_dir / "house.frame-2.plan.json"
        plan1_path.write_text(json.dumps(plan1, ensure_ascii=False), encoding="utf-8")
        plan2_path.write_text(json.dumps(plan2, ensure_ascii=False), encoding="utf-8")
        # 模拟 plan_building.py 输出：floors 不写 plan_path，内嵌平面已按轴网平移，单层平面无 level 字段
        embedded1 = json.loads(json.dumps(plan1))
        embedded2 = json.loads(json.dumps(plan2))
        building = {
            "schema": "design-agent/building@1",
            "source": {"file": str(dxf.resolve()), "levels": [{"level": 1, "frame": "frame-1"}, {"level": 2, "frame": "frame-2"}]},
            "storey": {"height": 3000},
            "floors": [
                {"level": 1, "name": "一层", "frame": "frame-1", "height": 3000, "elevation": 0.0, "plan": embedded1},
                {"level": 2, "name": "二层", "frame": "frame-2", "height": 3000, "elevation": 3000.0, "plan": embedded2},
            ],
        }
        building_path = plans_dir / "house.building.json"
        building_path.write_text(json.dumps(building, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(plan1_path.resolve()), "plan_sha256": project_change._sha256(plan1_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")

        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_building")
        check("真实整楼变更成功", applied["ok"], True)
        updated_building = json.loads(building_path.read_text(encoding="utf-8"))
        check("整楼各层层高同步", [floor["height"] for floor in updated_building["floors"]], [3900.0, 3900.0])
        check("整楼内嵌平面层高同步", [floor["plan"]["storey"]["height"] for floor in updated_building["floors"]], [3900.0, 3900.0])
        check("整楼各层单层平面同步", [json.loads(path.read_text(encoding="utf-8"))["storey"]["height"] for path in (plan1_path, plan2_path)], [3900.0, 3900.0])
        check("整楼各层单层平面墙体同步", [json.loads(path.read_text(encoding="utf-8"))["walls"][0]["height"] for path in (plan1_path, plan2_path)], [3900.0, 3900.0])

        # 修改其他楼层（二层）：二层整楼/单层同步，档案仍绑定一层，不得制造层高冲突
        level2 = project_change.apply_change(root, profile_path, {"storey_height_mm": 4200, "level": 2}, version_id="v_level2")
        check("修改二层成功", level2["ok"], True)
        check("二层单层平面更新", json.loads(plan2_path.read_text(encoding="utf-8"))["storey"]["height"], 4200.0)
        check("一层单层平面保持", json.loads(plan1_path.read_text(encoding="utf-8"))["storey"]["height"], 3900.0)
        synced = json.loads(profile_path.read_text(encoding="utf-8"))
        check("修改其他楼层不改档案绑定层高", synced.get("storey_height_mm"), 3900.0)
        check("修改其他楼层档案绑定哈希仍匹配一层", synced.get("plan_sha256"), project_change._sha256(plan1_path))
        import pipeline_status as pstat
        inspected = pstat.inspect(plans_dir, plan1_path, profile_path)
        stage2 = next(stage for stage in inspected["stages"] if stage["stage"] == 2)
        check("修改其他楼层后交付中心平面阶段不冲突", (stage2["done"], "待确认" not in stage2["hint"]), (True, True))

        # 再修改绑定楼层（一层）：跨字段重锁档案层高、确认状态与平面哈希
        level1 = project_change.apply_change(root, profile_path, {"storey_height_mm": 4500, "level": 1}, version_id="v_level1")
        check("修改绑定楼层成功", level1["ok"], True)
        relocked = json.loads(profile_path.read_text(encoding="utf-8"))
        check("跨字段重锁档案层高", relocked.get("storey_height_mm"), 4500.0)
        check("跨字段重锁档案确认状态", (relocked.get("storey_height_source"), relocked.get("storey_height_status")), ("user", "confirmed"))
        check("跨字段重锁档案平面哈希", relocked.get("plan_sha256"), project_change._sha256(plan1_path))
        check("跨字段重锁清理平面冲突值", "storey_height_plan_mm" in relocked, False)
        inspected2 = pstat.inspect(plans_dir, plan1_path, profile_path)
        stage2b = next(stage for stage in inspected2["stages"] if stage["stage"] == 2)
        check("跨字段重锁后交付中心平面阶段通过", (stage2b["done"], "待确认" not in stage2b["hint"]), (True, True))


    section("设计变更联动：新旧构建目录不误改历史整楼与历史平面")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        old_dir = root / ".design-agent" / "plans" / "build-old"
        new_dir = root / ".design-agent" / "plans" / "build-new"
        old_dir.mkdir(parents=True)
        new_dir.mkdir(parents=True)
        dxf = root / "D24.dxf"
        dxf.write_text("dxf", encoding="utf-8")
        profile_path = root / ".design-agent" / "project.json"

        def floor_plan(offset=0.0, height=3000):
            return {
                "schema": "design-agent/plan@1",
                "source": {"file": str(dxf.resolve()), "frame": "4"},
                "storey": {"height": height, "height_source": "plan", "height_status": "confirmed"},
                "bounds": {"width": 4000, "depth": 3000},
                "walls": [{"id": "W1", "start": [offset, 0], "end": [offset + 4000, 0], "thickness": 200, "height": height}],
                "openings": [], "rooms": [],
            }

        old_plan = floor_plan()
        old_plan_path = old_dir / "D24.L3.frame-4.plan.json"
        old_plan_path.write_text(json.dumps(old_plan, ensure_ascii=False), encoding="utf-8")
        old_plan_text = old_plan_path.read_text(encoding="utf-8")
        old_building = {
            "schema": "design-agent/building@1",
            "source": {"file": str(dxf.resolve()), "levels": [{"level": 3, "frame": "4"}]},
            "storey": {"height": 3000},
            "floors": [{
                "level": 3, "name": "三层", "frame": "4", "height": 3000, "elevation": 6000.0,
                "plan": floor_plan(offset=120.0),
            }],
        }
        old_building_path = old_dir / "D24.building.json"
        old_building_path.write_text(json.dumps(old_building, ensure_ascii=False), encoding="utf-8")
        old_building_text = old_building_path.read_text(encoding="utf-8")

        # 当前构建目录只有当前三层平面（真实 D24 平面没有 level 字段），档案绑定它
        current_plan_path = new_dir / "current.plan.json"
        current_plan_path.write_text(json.dumps(floor_plan(), ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(current_plan_path.resolve()), "plan_sha256": project_change._sha256(current_plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")

        applied = project_change.apply_change(
            root, profile_path, {"storey_height_mm": 3900, "level": 3}, version_id="v_two_builds"
        )
        check("新旧构建目录指定三层变更成功", applied["ok"], True)
        check("当前三层平面更新为 3900", json.loads(current_plan_path.read_text(encoding="utf-8"))["storey"]["height"], 3900.0)
        check("历史三层平面保持 3000 且内容不变", old_plan_path.read_text(encoding="utf-8"), old_plan_text)
        check("历史整楼保持 3000 且内容不变", old_building_path.read_text(encoding="utf-8"), old_building_text)
        check("历史整楼三层仍为 3000", json.loads(old_building_path.read_text(encoding="utf-8"))["floors"][0]["height"], 3000)
        check(
            "修改列表不含历史目录文件",
            [item["path"] for item in applied["modified"] if item.get("kind") in ("plan", "building")],
            [".design-agent/plans/build-new/current.plan.json"],
        )


    section("设计变更联动：两轮变更之间的人工编辑回滚后保留")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [],
            "rooms": [{"id": "R1", "name": "原始房间名", "area_m2": 12.0,
                       "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "name": "原始项目名",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_b1")
        mid_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        mid_plan["rooms"][0]["name"] = "两轮间人工房间名"
        plan_path.write_text(json.dumps(mid_plan, ensure_ascii=False), encoding="utf-8")
        mid_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        mid_profile["name"] = "两轮间人工项目名"
        profile_path.write_text(json.dumps(mid_profile, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, version_id="v_b2")

        rolled_second = project_change.rollback_change(root, "v_b2")
        check("第二轮回滚成功", rolled_second["ok"], True)
        after_second_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        after_second_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check(
            "回滚第二轮保留两轮之间的人工房间名与项目名",
            (after_second_plan["storey"]["height"], after_second_plan["rooms"][0]["name"],
             after_second_profile["storey_height_mm"], after_second_profile["name"]),
            (3900.0, "两轮间人工房间名", 3900.0, "两轮间人工项目名"),
        )
        rolled_first = project_change.rollback_change(root, "v_b1")
        check("再回滚第一轮成功", rolled_first["ok"], True)
        final_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        final_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check(
            "连续回滚两轮后仍保留两轮之间的人工编辑",
            (final_plan["storey"]["height"], final_plan["rooms"][0]["name"],
             final_profile["storey_height_mm"], final_profile["name"]),
            (3000.0, "两轮间人工房间名", 3000.0, "两轮间人工项目名"),
        )

    # 先回滚旧版本（跳过），再回滚新版本，也不能丢失两轮之间的人工编辑
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [{"id": "R1", "name": "原始房间名"}],
        }, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "name": "原始项目名",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_c1")
        mid_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        mid_plan["rooms"][0]["name"] = "跨轮人工房间名"
        plan_path.write_text(json.dumps(mid_plan, ensure_ascii=False), encoding="utf-8")
        mid_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        mid_profile["name"] = "跨轮人工项目名"
        profile_path.write_text(json.dumps(mid_profile, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, version_id="v_c2")
        project_change.rollback_change(root, "v_c1")
        project_change.rollback_change(root, "v_c2")
        final_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        final_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check(
            "逆序回滚两轮后仍保留人工编辑",
            (final_plan["storey"]["height"], final_plan["rooms"][0]["name"],
             final_profile["storey_height_mm"], final_profile["name"]),
            (3000.0, "跨轮人工房间名", 3000.0, "跨轮人工项目名"),
        )

    section("设计变更联动：回滚层高时恢复原墙高度并保留人工新增矮墙")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        base_walls = [
            {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000},
            {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000},
            {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000},
            {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000},
        ]
        base_plan = {
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": base_walls,
            "openings": [],
            "rooms": [{"id": "R1", "name": "客厅", "area_m2": 12.0,
                       "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }
        plan_path.write_text(json.dumps(base_plan, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_wall")
        changed_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        low_wall = {"id": "W5", "start": [2000, 0], "end": [2000, 1000], "thickness": 200, "height": 1200}
        changed_plan["walls"].append(low_wall)
        plan_path.write_text(json.dumps(changed_plan, ensure_ascii=False), encoding="utf-8")
        rolled = project_change.rollback_change(root, "v_wall")
        check("新增矮墙后回滚成功", rolled["ok"], True)
        restored_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        heights = {wall["id"]: wall["height"] for wall in restored_plan["walls"]}
        check("回滚恢复层高 3000", restored_plan["storey"]["height"], 3000.0)
        check("回滚恢复原有四面墙 3000", [heights[f"W{i}"] for i in (1, 2, 3, 4)], [3000, 3000, 3000, 3000])
        check("回滚保留人工新增矮墙 1200", heights.get("W5"), 1200)
        expected_plan = json.loads(json.dumps(base_plan))
        expected_plan["walls"].append(low_wall)
        expected_volume = pq.compute(expected_plan)["quantities"]["wall_volume"]
        actual_volume = pq.compute(restored_plan)["quantities"]["wall_volume"]
        check("回滚后墙体体积与正确值一致", actual_volume, expected_volume, tol=0.01)


    section("设计变更联动：已撤销版本不重复参与回滚")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [{"id": "R1", "name": "客厅", "area_m2": 12.0,
                                       "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_again")
        first = project_change.rollback_change(root, "v_again")
        check("首次回滚恢复到 3000", (first["ok"], json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"]), (True, 3000.0))
        # 人工确认层高 3900（平面与档案）
        confirmed_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        confirmed_plan["storey"]["height"] = 3900
        for wall in confirmed_plan["walls"]:
            wall["height"] = 3900
        plan_path.write_text(json.dumps(confirmed_plan, ensure_ascii=False), encoding="utf-8")
        confirmed_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        confirmed_profile.update({
            "storey_height_mm": 3900, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_sha256": project_change._sha256(plan_path),
        })
        profile_path.write_text(json.dumps(confirmed_profile, ensure_ascii=False), encoding="utf-8")
        repeated = project_change.rollback_change(root, "v_again")
        check("重复回滚已撤销版本不覆盖人工确认的 3900",
              (json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"],
               json.loads(profile_path.read_text(encoding="utf-8"))["storey_height_mm"]), (3900, 3900))
        check("重复回滚提示已回滚过", any("已回滚" in item for item in repeated.get("warnings") or []), True)

        # 已撤销的旧版本也不应在新版本回滚时再次把人工确认的层高改回 3000
        project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, version_id="v_after_confirm")
        rolled_new = project_change.rollback_change(root, "v_after_confirm")
        check("回滚新版本恢复到人工确认的 3900 而非旧版本 3000",
              (rolled_new["ok"], json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"],
               json.loads(profile_path.read_text(encoding="utf-8"))["storey_height_mm"]), (True, 3900.0, 3900.0))

    section("设计变更联动：撤销层高保留材料时档案与平面一致")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [{"id": "R1", "name": "客厅", "area_m2": 12.0,
                                       "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "materials": [{"item": "外墙", "spec": "石材"}],
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_height")
        project_change.apply_change(
            root, profile_path, {"material_change": {"from": "石材", "to": "铝板"}}, version_id="v_material"
        )
        rolled = project_change.rollback_change(root, "v_height")
        check("撤销层高成功", rolled["ok"], True)
        plan_after = json.loads(plan_path.read_text(encoding="utf-8"))
        profile_after = json.loads(profile_path.read_text(encoding="utf-8"))
        check("撤销层高后平面恢复 3000", (plan_after["storey"]["height"], plan_after["walls"][0]["height"]), (3000.0, 3000.0))
        check("撤销层高后档案恢复 3000", profile_after.get("storey_height_mm"), 3000.0)
        check("保留材料变更", any("铝板" in str(item.get("spec")) for item in profile_after.get("materials") or []), True)
        check("档案平面哈希与平面一致", profile_after.get("plan_sha256"), project_change._sha256(plan_path))
        import pipeline_status as pstat
        inspected = pstat.inspect(plans_dir, plan_path, profile_path)
        stage2 = next(stage for stage in inspected["stages"] if stage["stage"] == 2)
        check("撤销层高保留材料后交付中心平面阶段通过", (stage2["done"], "待确认" not in stage2["hint"]), (True, True))

    section("设计变更联动：历史楼层归属冲突不随目录排序变化")
    def run_history_order(names_to_levels):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            current_dir = plans_dir / "build-current"
            current_dir.mkdir(parents=True)
            dxf = root / "D24.dxf"
            dxf.write_text("dxf", encoding="utf-8")
            plan_data = {
                "schema": "design-agent/plan@1",
                "source": {"file": str(dxf.resolve()), "frame": "4"},
                "storey": {"height": 3000, "height_source": "plan", "height_status": "confirmed"},
                "bounds": {"width": 4000, "depth": 3000},
                "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
                "openings": [], "rooms": [],
            }
            current_path = current_dir / "current.plan.json"
            current_path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
            profile_path = root / ".design-agent" / "project.json"
            profile_path.write_text(json.dumps({
                "schema": "design-agent/project@1",
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
                "plan_file": str(current_path.resolve()), "plan_sha256": project_change._sha256(current_path),
                "decisions": [],
            }, ensure_ascii=False), encoding="utf-8")
            for dir_name, level in names_to_levels:
                hist_dir = plans_dir / dir_name
                hist_dir.mkdir(parents=True)
                hist_plan = json.loads(json.dumps(plan_data))
                hist_plan["source"]["frame"] = "4"
                (hist_dir / "D24.plan.json").write_text(json.dumps(hist_plan, ensure_ascii=False), encoding="utf-8")
                (hist_dir / "D24.building.json").write_text(json.dumps({
                    "schema": "design-agent/building@1",
                    "source": {"file": str(dxf.resolve()), "levels": [{"level": level, "frame": "4"}]},
                    "storey": {"height": 3000},
                    "floors": [{"level": level, "height": 3000, "elevation": 0.0, "plan": hist_plan}],
                }, ensure_ascii=False), encoding="utf-8")
            applied = project_change.apply_change(
                root, profile_path, {"storey_height_mm": 3900, "level": 3}, version_id="v_conflict"
            )
            return (
                applied["ok"],
                json.loads(current_path.read_text(encoding="utf-8"))["storey"]["height"],
                [item["path"] for item in applied.get("modified") or [] if item.get("kind") in ("plan", "building")],
            )

    order_a = run_history_order([("build-a", 2), ("build-b", 3)])
    order_b = run_history_order([("build-a", 3), ("build-b", 2)])
    check("历史楼层归属冲突时不按目录排序猜测", order_a, order_b)
    check("历史归属冲突时不修改当前平面", (order_a[0], order_a[1], order_a[2]), (False, 3000, []))

    # 前后两次写入相同值时，撤销第一版不得覆盖仍有效的第三版
    def setup_repeat():
        tmp = tempfile.TemporaryDirectory()
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 3,
            "storey": {"height": 3000, "height_status": "confirmed"},
            "review": {"status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": 3000} for i, pt in enumerate(corners)],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": corners}],
            "openings": [],
        }, ensure_ascii=False), encoding="utf-8")
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "storey_height_mm": 3000, "storey_height_status": "confirmed", "storey_height_source": "user",
            "materials": [{"item": "地板", "spec": "橡木"}], "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        return tmp, root, plan_path, profile_path

    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        for version, height in zip("ABC", (3900, 4200, 3900)):
            check("重复层高变更 %s 应用成功" % version,
                  project_change.apply_change(root, profile_path, {"storey_height_mm": height}, version)["ok"], True)
        rolled = project_change.rollback_change(root, "A")
        plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
        profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
        check("撤销第一版保留第三版重复写入的 3900",
              (rolled["ok"], plan_data["storey"]["height"], profile_data["storey_height_mm"],
               [wall["height"] for wall in plan_data["walls"]]),
              (True, 3900, 3900, [3900, 3900, 3900, 3900]))
        check("撤销第一版后平面哈希仍与档案一致", profile_data.get("plan_sha256"), project_change._sha256(plan_path))
    finally:
        tmp.cleanup()

    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        for version, source, target in (("A", "橡木", "胡桃木"), ("B", "胡桃木", "榉木"), ("C", "榉木", "胡桃木")):
            check("重复材料变更 %s 应用成功" % version, project_change.apply_change(
                root, profile_path, {"material_change": {"from": source, "to": target}}, version)["ok"], True)
        material_rolled = project_change.rollback_change(root, "A")
        material_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        check("撤销第一次材料替换保留第三次写入的胡桃木",
              (material_rolled["ok"], material_profile["materials"][0]["spec"]), (True, "胡桃木"))
    finally:
        tmp.cleanup()

    # 三次混合变更全部撤销后，平面、档案与交付预检一致
    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")
        project_change.apply_change(root, profile_path, {"material_change": {"from": "橡木", "to": "胡桃木"}}, "B")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, "C")
        rollbacks = [project_change.rollback_change(root, version) for version in "ABC"]
        plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
        profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
        check("混合变更三次回滚均成功", all(item["ok"] for item in rollbacks), True)
        check("混合变更全部撤销后层高与材料回到初始值",
              (plan_data["storey"]["height"], profile_data["storey_height_mm"],
               profile_data["materials"][0]["spec"], profile_data.get("plan_sha256") == project_change._sha256(plan_path)),
              (3000, 3000, "橡木", True))
        import pipeline_status as pstat
        inspected = pstat.inspect(root / ".design-agent" / "plans", plan_path, profile_path)
        stage2 = next(stage for stage in inspected["stages"] if stage["stage"] == 2)
        check("混合变更全部撤销后交付中心平面阶段通过", (stage2["done"], "待确认" not in stage2["hint"]), (True, True))
    finally:
        tmp.cleanup()

    # 任一文件备份缺失时整体拒绝回滚，不得留下半截修改
    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")
        manifest = json.loads((root / ".design-agent" / "versions" / "A" / "manifest.json").read_text(encoding="utf-8"))
        profile_entry = next(item for item in manifest["modified"] if item.get("kind") == "profile")
        backup = root / profile_entry["backup"]
        backup.rename(backup.with_suffix(".missing"))
        plan_before = plan_path.read_bytes()
        profile_before = profile_path.read_bytes()
        rolled = project_change.rollback_change(root, "A")
        check("备份缺失时回滚返回失败", rolled["ok"], False)
        check("备份缺失错误指明缺失文件", any("备份缺失" in item for item in rolled.get("errors") or []), True)
        check("备份缺失时平面保持原状", plan_path.read_bytes(), plan_before)
        check("备份缺失时档案保持原状", profile_path.read_bytes(), profile_before)
    finally:
        tmp.cleanup()

    # 28 种撤销顺序：每一步都与剩余有效操作应产生的高度/材料一致
    import itertools

    def run_rollback_order(sequence, undo_order):
        ops = {
            "A": {"storey_height_mm": 3900},
            "B": {"material_change": {"from": "橡木", "to": "胡桃木"}},
            "C": {"storey_height_mm": 4200},
            "D": {"storey_height_mm": 4500},
        }
        tmp, root, plan_path, profile_path = setup_repeat()
        try:
            for version in sequence:
                assert project_change.apply_change(root, profile_path, ops[version], version)["ok"]
            undone = ""
            for version in undo_order:
                undone += version
                rolled = project_change.rollback_change(root, version)
                height = 3000
                spec = "橡木"
                for applied in sequence:
                    if applied in undone:
                        continue
                    if applied == "B":
                        spec = "胡桃木"
                    else:
                        height = ops[applied]["storey_height_mm"]
                plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
                profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
                if not rolled["ok"]:
                    return False
                if (plan_data["storey"]["height"], profile_data["storey_height_mm"],
                        profile_data["materials"][0]["spec"], profile_data.get("plan_sha256") == project_change._sha256(plan_path)) != (height, height, spec, True):
                    return False
                if [wall["height"] for wall in plan_data["walls"]] != [height] * 4:
                    return False
            return True
        finally:
            tmp.cleanup()

    order_results = []
    for sequence in ("AC", "AB", "ABC", "ACB", "BAC", "ACD"):
        for undo_order in itertools.permutations(sequence):
            order_results.append(run_rollback_order(sequence, undo_order))
    check("28 种撤销顺序每一步均与剩余有效操作一致", (len(order_results), all(order_results)), (28, True))

    # 应用写入失败：恢复已写文件且不留下版本目录
    from unittest.mock import patch as mock_patch
    for failure_kind in ("profile", "manifest"):
        tmp, root, plan_path, profile_path = setup_repeat()
        try:
            versions_dir = root / ".design-agent" / "versions"
            target = profile_path if failure_kind == "profile" else versions_dir / "A" / "manifest.json"
            plan_before = plan_path.read_bytes()
            profile_before = profile_path.read_bytes()
            original_write = project_change._write_json

            def failing_write(path, data, target=target, original_write=original_write):
                if Path(path) == Path(target):
                    raise OSError("simulated write failure")
                return original_write(path, data)

            with mock_patch.object(project_change, "_write_json", side_effect=failing_write):
                result = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")
            check("应用写入失败返回失败（%s）" % failure_kind, result["ok"], False)
            check("应用写入失败恢复平面（%s）" % failure_kind, plan_path.read_bytes(), plan_before)
            check("应用写入失败恢复档案（%s）" % failure_kind, profile_path.read_bytes(), profile_before)
            check("应用写入失败不留版本目录（%s）" % failure_kind, (versions_dir / "A").exists(), False)
        finally:
            tmp.cleanup()

    # 回滚任一写入点失败：业务文件与版本清单一起恢复，重试可正常完成
    for failure_kind in ("source", "manifest_first", "manifest_second"):
        tmp, root, plan_path, profile_path = setup_repeat()
        try:
            versions_dir = root / ".design-agent" / "versions"
            check("回滚故障用例前置 A 应用成功（%s）" % failure_kind,
                  project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")["ok"], True)
            check("回滚故障用例前置 B 应用成功（%s）" % failure_kind,
                  project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, "B")["ok"], True)
            check("回滚故障用例前置 A 延后撤销（%s）" % failure_kind,
                  project_change.rollback_change(root, "A")["ok"], True)
            target = {
                "source": profile_path,
                "manifest_first": versions_dir / "B" / "manifest.json",
                "manifest_second": versions_dir / "A" / "manifest.json",
            }[failure_kind]
            watched = [
                plan_path, profile_path,
                versions_dir / "A" / "manifest.json",
                versions_dir / "B" / "manifest.json",
            ]
            before = {path: path.read_bytes() for path in watched}
            original_write = project_change._write_json

            def failing_write(path, data, target=target, original_write=original_write):
                if Path(path) == Path(target):
                    raise OSError("simulated write failure")
                return original_write(path, data)

            with mock_patch.object(project_change, "_write_json", side_effect=failing_write):
                failed = project_change.rollback_change(root, "B")
            check("回滚写入失败返回失败（%s）" % failure_kind, failed["ok"], False)
            check("回滚写入失败全部文件保持原状（%s）" % failure_kind,
                  {path: path.read_bytes() for path in watched}, before)
            retry = project_change.rollback_change(root, "B")
            plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
            profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
            check("解除故障后重试恢复到 3000（%s）" % failure_kind,
                  (retry["ok"], plan_data["storey"]["height"], profile_data["storey_height_mm"],
                   profile_data.get("plan_sha256") == project_change._sha256(plan_path)),
                  (True, 3000, 3000, True))
        finally:
            tmp.cleanup()

    # 当前文件缺失/损坏、备份快照与清单哈希不符时整体拒绝回滚
    for mode in ("missing_profile", "broken_profile", "missing_plan", "wrong_backup"):
        tmp, root, plan_path, profile_path = setup_repeat()
        try:
            versions_dir = root / ".design-agent" / "versions"
            check("异常输入用例前置应用成功（%s）" % mode,
                  project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")["ok"], True)
            manifest = json.loads((versions_dir / "A" / "manifest.json").read_text(encoding="utf-8"))
            if mode == "missing_profile":
                profile_path.rename(profile_path.with_suffix(".absent"))
            elif mode == "broken_profile":
                profile_path.write_bytes(b"{")
            elif mode == "missing_plan":
                plan_path.rename(plan_path.with_suffix(".absent"))
            else:
                plan_entry = next(item for item in manifest["modified"] if item.get("kind") == "plan")
                backup = root / plan_entry["backup"]
                backup.write_text(json.dumps({
                    "schema": "design-agent/plan@1", "level": 3,
                    "storey": {"height": 2800}, "walls": [], "rooms": [], "openings": [],
                }, ensure_ascii=False), encoding="utf-8")
            watched = [path for path in (plan_path, profile_path) if path.exists()] + [versions_dir / "A" / "manifest.json"]
            before = {path: path.read_bytes() for path in watched}
            rolled = project_change.rollback_change(root, "A")
            check("输入/快照异常拒绝回滚（%s）" % mode, rolled["ok"], False)
            check("输入/快照异常给出具体文件（%s）" % mode,
                  any(any(word in error for word in ("拒绝", "校验失败", "备份缺失")) for error in rolled.get("errors") or []), True)
            check("输入/快照异常不修改任何文件（%s）" % mode,
                  {path: path.read_bytes() for path in watched}, before)
        finally:
            tmp.cleanup()

    # 原本没有项目档案时首次变更自动创建档案，回滚可安全撤销到未创建状态
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": corners}],
            "openings": [],
        }, ensure_ascii=False), encoding="utf-8")
        plan_original = plan_path.read_bytes()
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")
        check("无档案时首次变更成功并创建档案", (applied["ok"], profile_path.exists()), (True, True))
        rolled = project_change.rollback_change(root, "A")
        check("首次创建的档案可安全撤销",
              (rolled["ok"], plan_path.read_bytes() == plan_original, profile_path.exists()),
              (True, True, False))
        check("首次建档回滚后保留版本记录", (root / ".design-agent" / "versions" / "A" / "manifest.json").exists(), True)
    finally:
        tmp.cleanup()

    # 无人工编辑的回滚恢复原始文件字节，原工程量哈希仍匹配
    import project_delivery as pdel
    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
        plan_path.write_bytes((json.dumps(plan_data, ensure_ascii=False, indent=1) + "\n").encode("utf-8"))
        profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
        profile_data["plan_sha256"] = project_change._sha256(plan_path)
        profile_path.write_bytes(json.dumps(profile_data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        plan_original = plan_path.read_bytes()
        profile_original = profile_path.read_bytes()
        quantity_path = root / ".design-agent" / "report" / "quantity.json"
        quantity_path.parent.mkdir(parents=True)
        quantity_path.write_text(json.dumps({
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path.resolve()), "planSha256": project_change._sha256(plan_path)},
            "parameters": {"storey_height": 3000, "storey_height_status": "confirmed"},
            "quantities": {"floor_area_all": 8},
        }, ensure_ascii=False), encoding="utf-8")
        check("非标准缩进平面变更成功",
              project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")["ok"], True)
        rolled = project_change.rollback_change(root, "A")
        check("无人工编辑回滚恢复平面原始字节", plan_path.read_bytes(), plan_original)
        check("无人工编辑回滚恢复档案原始字节", profile_path.read_bytes(), profile_original)
        check("无人工编辑回滚不误报保留人工编辑",
              (rolled["ok"], any("人工编辑" in item for item in rolled.get("warnings") or [])), (True, False))
        delivery = pdel.build_delivery(root, plan=plan_path, profile=profile_path, dry_run=True)
        check("无人工编辑回滚后原工程量不再错配", [entry["reason"] for entry in delivery["mismatched"]], [])
        check("无人工编辑回滚后无过期清单", len(delivery["stale"]), 0)
    finally:
        tmp.cleanup()

    # 层高变更同步自动柱高，保留明确设计的异高柱，来源不明的异高柱提示核实
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        base_plan = {
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000, "height_source": "explicit", "height_status": "confirmed"},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "columns": [
                {"id": "K1", "center": [0, 0], "width": 400, "depth": 400, "height": 3000, "height_source": "storey"},
                {"id": "K2", "center": [4000, 0], "width": 400, "depth": 400, "height": 1500, "height_source": "user"},
                {"id": "K3", "center": [0, 3000], "width": 400, "depth": 400, "height": 2800},
            ],
            "rooms": [], "openings": [],
        }
        plan_path.write_text(json.dumps(base_plan, ensure_ascii=False), encoding="utf-8")
        plan_original = plan_path.read_bytes()
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "plan_file": str(plan_path.resolve()), "plan_sha256": project_change._sha256(plan_path),
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 2700}, "v_col")
        plan_after = json.loads(plan_path.read_text(encoding="utf-8"))
        heights = {column["id"]: column["height"] for column in plan_after["columns"]}
        check("层高变更同步自动柱高", (applied["ok"], heights["K1"], plan_after["walls"][0]["height"]), (True, 2700, 2700))
        check("层高变更保留明确设计的异高柱", heights["K2"], 1500)
        check("来源不明的异高柱保留原值并提示核实",
              (heights["K3"], any("请核实" in item for item in plan_after.get("warnings") or [])), (2800, True))
        rolled = project_change.rollback_change(root, "v_col")
        check("柱高回滚恢复原值", rolled["ok"] and plan_path.read_bytes() == plan_original, True)
    finally:
        tmp.cleanup()

    # 跨楼层部分撤销后按有效层高重算自动标高与整楼汇总，全部撤销恢复原整楼字节
    tmp = tempfile.TemporaryDirectory()
    try:
        import copy
        import plan_building
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        profile_path = root / ".design-agent" / "project.json"

        def floor_plan(level):
            corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
            return {
                "schema": "design-agent/plan@1", "level": level,
                "storey": {"height": 3000, "height_status": "confirmed"},
                "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                           "thickness": 200, "height": 3000} for i, pt in enumerate(corners)],
                "columns": [{"id": "K1", "center": [0, 0], "width": 400, "depth": 400,
                             "height": 3000, "height_source": "storey"}],
                "rooms": [{"id": "R1", "name": "客厅", "polygon": corners}], "openings": [],
            }

        floors = []
        for level in (1, 2, 3):
            path = plans_dir / ("active.L%d.plan.json" % level)
            path.write_text(json.dumps(floor_plan(level), ensure_ascii=False), encoding="utf-8")
            floors.append({"level": level, "plan_path": str(path), "height": 3000,
                           "elevation": 0.0, "plan": json.loads(path.read_text(encoding="utf-8"))})
        plan_building.compute_cumulative_elevations(floors)
        building_path = plans_dir / "house.building.json"
        building = {"schema": "design-agent/building@1", "storey": {"height": 3000}, "floors": floors}
        building_path.write_text(json.dumps(building, ensure_ascii=False), encoding="utf-8")
        building_original = building_path.read_bytes()
        bound_plan = plans_dir / "active.L3.plan.json"
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "plan_file": str(bound_plan.resolve()), "plan_sha256": project_change._sha256(bound_plan),
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        check("跨楼层变更 A 应用成功", project_change.apply_change(root, profile_path, {"storey_height_mm": 3900, "level": 1}, "A")["ok"], True)
        check("跨楼层变更 B 应用成功", project_change.apply_change(root, profile_path, {"storey_height_mm": 4200, "level": 2}, "B")["ok"], True)
        rolled_a = project_change.rollback_change(root, "A")
        building_after_a = json.loads(building_path.read_text(encoding="utf-8"))
        check("仅撤销低楼层后按剩余层高重算上层标高",
              (rolled_a["ok"], [floor["height"] for floor in building_after_a["floors"]],
               [floor["elevation"] for floor in building_after_a["floors"]]),
              (True, [3000, 4200, 3000], [0, 3000, 7200]))
        check("撤销低楼层后整楼 per_floor 与有效层高一致",
              building_after_a["storey"].get("per_floor", {}).get("2"), 4200)
        rolled_b = project_change.rollback_change(root, "B")
        check("全部撤销后整楼恢复原始字节", (rolled_b["ok"], building_path.read_bytes() == building_original), (True, True))
        check("全部撤销后不再误报保留人工编辑",
              any("人工编辑" in item for item in (rolled_a.get("warnings") or []) + (rolled_b.get("warnings") or [])), False)
        # 嵌入整楼的单层平面柱高随层高同步
        building_data = json.loads(building_path.read_text(encoding="utf-8"))
        check("整楼撤销后内嵌平面柱高恢复 3000",
              [floor["plan"]["columns"][0]["height"] for floor in building_data["floors"]], [3000, 3000, 3000])
    finally:
        tmp.cleanup()

    # 首次新建档案后追加人工决策：回滚只撤销版本写入字段，保留用户决策
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "plan.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        plan_path.write_text(json.dumps({
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000, "height_status": "confirmed"},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": corners}], "openings": [],
        }, ensure_ascii=False), encoding="utf-8")
        check("新建档案变更成功",
              project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")["ok"], True)
        created_profile = json.loads(profile_path.read_text(encoding="utf-8"))
        created_profile["decisions"].append({"text": "保留原木色", "source": "user", "date": "2026-12-18"})
        profile_path.write_text(json.dumps(created_profile, ensure_ascii=False), encoding="utf-8")
        rolled = project_change.rollback_change(root, "A")
        profile_after = json.loads(profile_path.read_text(encoding="utf-8"))
        plan_after = json.loads(plan_path.read_text(encoding="utf-8"))
        import pipeline_status as pstat
        check("新建档案回滚保留人工决策并撤销版本字段",
              (rolled["ok"], any(item.get("text") == "保留原木色" for item in profile_after.get("decisions") or []),
               any("变更版本 A" in str(item.get("text")) for item in profile_after.get("decisions") or []),
               profile_after.get("storey_height_mm")),
              (True, True, False, None))
        check("新建档案回滚后平面与有效层高一致",
              (plan_after["storey"]["height"], pstat._effective_height(plan_after, profile_after)),
              (3000, (3000.0, "confirmed")))
    finally:
        tmp.cleanup()

    # 应用前已有档案损坏时拒绝覆盖，不修改平面
    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        profile_path.write_bytes(b'{"name":"demo","decisions":[')
        profile_before = profile_path.read_bytes()
        plan_before = plan_path.read_bytes()
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")
        check("已有档案损坏时拒绝应用并说明内容无效",
              (applied["ok"], any("内容无效" in error for error in applied.get("errors") or [])), (False, True))
        check("已有档案损坏时平面与档案均不改动",
              (plan_path.read_bytes() == plan_before, profile_path.read_bytes() == profile_before), (True, True))
    finally:
        tmp.cleanup()

    # 应用写入与补偿写入连续失败：保留版本备份目录供恢复，不清理
    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        versions_dir = root / ".design-agent" / "versions"
        manifest_path = versions_dir / "A" / "manifest.json"
        plan_before = plan_path.read_bytes()
        original_write = project_change._write_json
        original_write_bytes = Path.write_bytes

        def fail_manifest(path, data):
            if Path(path) == manifest_path:
                raise OSError("manifest interrupted")
            return original_write(path, data)

        def fail_restore(path, data):
            if Path(path) == plan_path and data == plan_before:
                raise OSError("restoration interrupted")
            return original_write_bytes(path, data)

        with mock_patch.object(project_change, "_write_json", side_effect=fail_manifest), \
                mock_patch.object(Path, "write_bytes", new=fail_restore):
            applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, "A")
        backup_files = list((versions_dir / "A").rglob("*.json")) if (versions_dir / "A").exists() else []
        check("双故障时报告失败且列出无法恢复文件",
              (applied["ok"], any("无法恢复" in error for error in applied.get("errors") or [])), (False, True))
        check("双故障时保留含原始平面的版本备份目录",
              ((versions_dir / "A").exists(), any(path.read_bytes() == plan_before for path in backup_files)), (True, True))
    finally:
        tmp.cleanup()

    # 显式传入与默认层高相同的值：仍需确认平面层高状态，避免档案已确认而平面仍待确认
    tmp, root, plan_path, profile_path = setup_repeat()
    try:
        plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
        plan_data["storey"] = {"height": 2800, "height_source": "default", "height_status": "pending"}
        for wall in plan_data["walls"]:
            wall["height"] = 2800
        plan_path.write_bytes((json.dumps(plan_data, ensure_ascii=False) + "\n").encode("utf-8"))
        profile_data = json.loads(profile_path.read_text(encoding="utf-8"))
        for key in ("storey_height_mm", "storey_height_source", "storey_height_status"):
            profile_data.pop(key, None)
        profile_data["plan_sha256"] = project_change._sha256(plan_path)
        profile_path.write_bytes((json.dumps(profile_data, ensure_ascii=False) + "\n").encode("utf-8"))
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 2800}, "v_confirm")
        plan_after = json.loads(plan_path.read_text(encoding="utf-8"))
        profile_after = json.loads(profile_path.read_text(encoding="utf-8"))
        check("确认默认层高相同值同时写回平面与档案状态",
              (applied["ok"],
               "plan" in [entry.get("kind") for entry in applied.get("modified") or []],
               plan_after["storey"]["height_source"], plan_after["storey"]["height_status"],
               profile_after.get("storey_height_mm"), profile_after.get("storey_height_status"),
               profile_after.get("plan_sha256") == project_change._sha256(plan_path)),
              (True, True, "user", "confirmed", 2800, "confirmed", True))
    finally:
        tmp.cleanup()


def test_opening_width_from_code():
    section("门窗宽度：实测比编号小 2.5% 时以编号为准")
    import plan_core

    def line(a, b, layer):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    # 240 厚墙，x=1000–1877.5 是门洞（比 M0921 的 900 小 2.5%，门窗块常这么画）
    walls = [line((x0, y), (x1, y), "WALL") for y in (-120, 120) for x0, x1 in ((0, 1000), (1877.5, 5000))]
    arc = [(1000 + 877.5 * math.cos(math.radians(90 * i / 12)), 120 + 877.5 * math.sin(math.radians(90 * i / 12))) for i in range(13)]
    door = [line((1000, 120), (1000, 997.5), "DOOR"), {"layer": "DOOR", "type": "ARC", "points": arc, "closed": False}]
    texts = [{"text": "M0921", "anchor": (1438, -600), "height": 300, "layer": "TEXT"}]
    roles = {"wall": walls, "door": door, "window": [], "room": [], "column": []}
    plan = plan_core.build_plan(roles, texts)
    d = next(o for o in plan["openings"] if o["type"] == "door")
    check("实测 877.5 按编号取 900", d["width"], 900, tol=1)
    check("高度取编号的 2100", d["height"], 2100, tol=1)
    check("编号", d.get("code"), "M0921")
    check("洞口中心不动（原来 1438.75）", d["offset"] + d["width"] / 2, 1438.75, tol=2)
    check("注明按编号取宽", any("宽度按图上编号" in a for a in plan["assumptions"]), True)
    check("结构校验", plan_core.validate_plan(plan), [])

    # 差 9%（820 vs 900）超出「以编号为准」的 5%：宽度按实测，并给出核对提示
    walls2 = [line((x0, y), (x1, y), "WALL") for y in (-120, 120) for x0, x1 in ((0, 1000), (1820, 5000))]
    arc2 = [(1000 + 820 * math.cos(math.radians(90 * i / 12)), 120 + 820 * math.sin(math.radians(90 * i / 12))) for i in range(13)]
    door2 = [line((1000, 120), (1000, 940), "DOOR"), {"layer": "DOOR", "type": "ARC", "points": arc2, "closed": False}]
    plan2 = plan_core.build_plan(dict(roles, wall=walls2, door=door2), texts)
    d2 = next(o for o in plan2["openings"] if o["type"] == "door")
    check("差 9% 时宽度按实测", d2["width"], 820, tol=1)
    check("并提示核对编号", any("相差超过" in w for w in plan2["warnings"]), True)


def test_room_confidence():
    section("房间面积置信度：四面被墙围住才是高，推断矩形没围住要标低")
    import plan_core

    def hwall(y, x0, x1):
        return {"base": {"d": (1.0, 0.0), "n": (0.0, 1.0), "offset": y}, "t0": x0, "t1": x1, "thickness": 200}

    def vwall(x, y0, y1):
        return {"base": {"d": (0.0, 1.0), "n": (-1.0, 0.0), "offset": -x}, "t0": y0, "t1": y1, "thickness": 200}

    closed = [hwall(0, 0, 4000), hwall(3000, 0, 4000), vwall(0, 0, 3000), vwall(4000, 0, 3000)]
    rooms = plan_core.rooms_from_labels([{"text": "主卧", "anchor": (900, 1500), "height": 300, "layer": "ROOM"}], closed, plan_core.DEFAULTS)
    check("四面围合：面积", round(plan_core.polygon_area(rooms[0]["polygon"]) / 1e6, 2), 10.64)
    check("四面围合：置信度高", plan_core.room_confidence(rooms[0], 10.64), "high")

    # 上下两道墙只盖住房间宽度的 1/4 和 3/8：这个「房间」其实不是矩形
    open_sides = [hwall(0, 0, 1000), hwall(3000, 0, 1500), vwall(0, 0, 3000), vwall(4000, 0, 3000)]
    rooms2 = plan_core.rooms_from_labels([{"text": "门厅", "anchor": (900, 1500), "height": 300, "layer": "ROOM"}], open_sides, plan_core.DEFAULTS)
    check("墙只盖住部分：支撑率 < 0.7", rooms2[0]["support"] < 0.7, True)
    check("墙只盖住部分：置信度低", plan_core.room_confidence(rooms2[0], 10.64), "low")

    # 图上标了面积且算出来的对得上：即使轮廓是推断的也算高
    rooms2[0]["label_area_m2"] = round(plan_core.polygon_area(rooms2[0]["polygon"]) / 1e6, 2)
    check("与图上标注一致时置信度高", plan_core.room_confidence(rooms2[0], plan_core.polygon_area(rooms2[0]["polygon"]) / 1e6), "high")

    poly_room = {"source": "polyline", "label_area_m2": None}
    check("闭合轮廓线：置信度高", plan_core.room_confidence(poly_room, 12.0), "high")


def test_building_type():
    section("建筑类型识别")
    check("主卧 → 住宅", pg.infer_building_type(bedroom_plan()), "residential")
    check("两间教室 → 教育", pg.infer_building_type({"rooms": [{"name": "教室"}, {"name": "教室"}, {"name": "开水间"}]}), "education")
    check("教室和办公室打平 → 未识别", pg.infer_building_type({"rooms": [{"name": "教室"}, {"name": "办公室"}]}), "unknown")
    check("认不出 → 未识别", pg.infer_building_type({"rooms": [{"name": "房间1"}]}), "unknown")
    check("没有房间 → 未识别", pg.infer_building_type({"rooms": []}), "unknown")


def test_codecheck_uncovered():
    section("规范初查：规则库不覆盖的建筑类型不做判定")
    plan = bedroom_plan()
    plan["rooms"] = [
        {"id": "R1", "name": "教室", "area_m2": 12.0, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]},
        {"id": "R2", "name": "教室", "area_m2": 12.0, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]},
    ]
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "school.plan.json")
        Path(path).write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")

        def run(*extra):
            return subprocess.run(
                [sys.executable, str(SCRIPTS / "plan_codecheck.py"), "--plan", path, "--no-image", *extra],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )

        refused = run()
        check("不覆盖时退出码为 2", refused.returncode, 2)
        check("说明没有做判定", "没有做判定" in refused.stdout, True)
        check("报告里写了怎么继续", "plan_rules.residential.json" in refused.stdout or "规则库" in refused.stdout, True)
        report = Path(tmp) / "school.codecheck.md"
        check("写出了说明报告", report.exists(), True)

        forced = run("--building-type", "residential")
        check("指定住宅后照常判定（层高 2800 < 3000）", forced.returncode, 1)
        check("判定里出现层高", "层高" in forced.stdout, True)


def test_frames_tiled_sheet():
    section("图幅：一张图纸里平铺多个带图名的图幅")
    import cad_core

    outer = [0, 0, 100000, 60000]
    f1, f2, f3 = [1000, 1000, 30000, 20000], [35000, 1000, 65000, 20000], [1000, 25000, 30000, 50000]
    boxes = [outer, f1, f2, f3]
    texts = [
        {"text": "一层平面图", "anchor": [2000, 1500], "height": 300},
        {"text": "二层平面图", "anchor": [36000, 1500], "height": 300},
        {"text": "南立面图", "anchor": [2000, 25500], "height": 300},
    ]
    frames = cad_core.organize_frames(boxes, outer, "model", texts)
    check("平铺图幅：按图名分出 3 个", len(frames), 3)
    check("不含整张图纸边框", any(frame["bbox"] == outer for frame in frames), False)
    check("编号按阅读顺序（先上后下、先左后右）", [frame["bbox"] for frame in frames], [f3, f1, f2])

    plain = cad_core.organize_frames(boxes, outer, "model", [])
    check("没有图名时退回包含关系（只剩图纸边框）", len(plain), 1)


def test_text_point():
    section("房间名定位：用文字包围盒中心，不用左下角插入点")
    import plan_core

    check("有中心点时用中心", plan_core.text_point({"text": "卧室", "anchor": [1000, 2000], "point": [1300, 2150]}), (1300, 2150))
    check("没有时退回 anchor", plan_core.text_point({"text": "卧室", "anchor": [1, 2]}), (1, 2))


def test_room_regions():
    section("房间轮廓：从房间名泛洪取被墙围住的那一片")
    import plan_core

    def hwall(y, x0, x1):
        return {"base": {"d": (1.0, 0.0), "n": (0.0, 1.0), "offset": y}, "t0": x0, "t1": x1, "thickness": 200}

    def vwall(x, y0, y1):
        return {"base": {"d": (0.0, 1.0), "n": (-1.0, 0.0), "offset": -x}, "t0": y0, "t1": y1, "thickness": 200}

    label = [{"text": "卧室", "anchor": (2000, 1500), "height": 300, "layer": "ROOM"}]

    # 8000×3000 的一整间，中间只有半截隔墙（y 1000–2000）：两半连通，应该算作一间
    open_mid = [hwall(0, 0, 8000), hwall(3000, 0, 8000), vwall(0, 0, 3000), vwall(8000, 0, 3000), vwall(4000, 1000, 2000)]
    rooms = plan_core.rooms_from_labels(label, open_mid, plan_core.DEFAULTS)
    check("连通的两半算一间", len(rooms), 1)
    check("来源是泛洪", rooms[0]["source"], "inferred-region")
    check("面积是整间 7800×2800", round(plan_core.polygon_area(rooms[0]["polygon"]) / 1e6, 2), 21.84)
    check("置信度高", plan_core.room_confidence(rooms[0], 21.84), "high")

    # 隔墙画通到底：两半各自成间，只取房间名所在的那半
    closed_mid = open_mid[:4] + [vwall(4000, 0, 3000)]
    rooms2 = plan_core.rooms_from_labels(label, closed_mid, plan_core.DEFAULTS)
    check("整道隔墙分开：取左半间 3800×2800", round(plan_core.polygon_area(rooms2[0]["polygon"]) / 1e6, 2), 10.64)

    # 顶墙只画了一半（隔断没画）：泛洪漏到图框外面，退回矩形并标低置信度
    leaking = [hwall(0, 0, 8000), hwall(3000, 0, 4000), vwall(0, 0, 3000), vwall(8000, 0, 3000)]
    rooms3 = plan_core.rooms_from_labels(label, leaking, plan_core.DEFAULTS)
    check("漏出去时退回矩形", rooms3[0]["source"], "inferred-rect")
    check("矩形按最近的墙取 7800×2800", round(plan_core.polygon_area(rooms3[0]["polygon"]) / 1e6, 2), 21.84)
    check("置信度判低", plan_core.room_confidence(rooms3[0], 21.84, rooms3[0].get("enclosed")), "low")

    regions = plan_core.room_regions(open_mid, plan_core.DEFAULTS)
    area, touches_edge = regions.probe((2000, 1500))
    check("泛洪区域不碰边界", touches_edge, False)
    check("泛洪面积扣掉了中间那截隔墙", round(area / 1e6, 1), 21.6)

    # L 形房间：6000×6000 缺掉右上角 3000×3000，轮廓要跟着拐，不能退回包围盒
    l_shape = [hwall(0, 0, 6000), vwall(6000, 0, 3000), hwall(3000, 3000, 6000), vwall(3000, 3000, 6000), hwall(6000, 0, 3000), vwall(0, 0, 6000)]
    rooms4 = plan_core.rooms_from_labels([{"text": "客厅", "anchor": (1500, 1500), "height": 300, "layer": "ROOM"}], l_shape, plan_core.DEFAULTS)
    poly = rooms4[0]["polygon"]
    check("L 形房间面积", round(plan_core.polygon_area(poly) / 1e6, 2), 24.64)
    check("L 形轮廓是 6 个顶点", len(poly), 6)
    check("L 形包围盒会比实际大（对照）", round((max(p[0] for p in poly) - min(p[0] for p in poly)) * (max(p[1] for p in poly) - min(p[1] for p in poly)) / 1e6, 2), 33.64)

    # 内墙在 1525（不是格子大小的整数倍）：轮廓要贴到墙面 1425，不能停在栅格边 1450
    offset = [hwall(0, 0, 4000), hwall(3000, 0, 4000), vwall(0, 0, 3000), vwall(4000, 0, 3000), hwall(1525, 0, 4000)]
    rooms5 = plan_core.rooms_from_labels([{"text": "卧室", "anchor": (2000, 700), "height": 300, "layer": "ROOM"}], offset, plan_core.DEFAULTS)
    snapped = rooms5[0]["polygon"]
    check("轮廓贴到墙面：上边正好在 1425", max(p[1] for p in snapped), 1425, tol=0.5)
    check("贴墙后的面积 3800×1325", round(plan_core.polygon_area(snapped) / 1e6, 3), 5.035, tol=0.01)


def test_codecheck_low_coverage():
    section("规范初查：房间只占外包面积一半以下时不判定")
    plan = bedroom_plan()
    plan["bounds"] = {"width": 20000, "depth": 20000}  # 400㎡ 的图里只有一间 12㎡ 的房间
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "sparse.plan.json")
        Path(path).write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_codecheck.py"), "--plan", path, "--no-image"],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("退出码为 2", proc.returncode, 2)
        check("说明房间占比过低", "只占外包面积" in proc.stdout, True)
        check("没有给出判定", "不满足" not in proc.stdout, True)


def test_extract_columns_and_codes():
    section("实测图纸回归：柱断墙线 / 门窗同图层 / 门窗编号 / 非房间名文字")
    import plan_core

    def line(a, b, layer):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    # 一道 240 厚的墙，x=4700–5300 被 600×600 的柱子断开，x=7000–7900 是门洞
    walls = [line((x0, y), (x1, y), "WALL") for y in (-120, 120) for x0, x1 in ((0, 4700), (5300, 7000), (7900, 10000))]
    # 窗和门都画在 WINDOW 图层（天正 T3 导出就是这样）：窗是四条平行线，门是门扇线 + 门弧
    window = [line((1000, y), (2500, y), "WINDOW") for y in (-120, -40, 40, 120)]
    window += [line((1000, -120), (1000, 120), "WINDOW"), line((2500, -120), (2500, 120), "WINDOW")]
    arc_pts = [(7000 + 900 * math.cos(math.radians(90 * i / 12)), 120 + 900 * math.sin(math.radians(90 * i / 12))) for i in range(13)]
    door = [line((7000, 120), (7000, 1020), "WINDOW"), {"layer": "WINDOW", "type": "ARC", "points": arc_pts, "closed": False}]
    column = [{"layer": "COLUMN", "type": "LWPOLYLINE", "points": [(4700, -300), (5300, -300), (5300, 300), (4700, 300)], "closed": True}]
    texts = [
        {"text": "C1515", "anchor": (1750, -600), "height": 300, "layer": "WINDOW_TEXT"},
        {"text": "M0921", "anchor": (7450, -600), "height": 300, "layer": "WINDOW_TEXT"},
    ]
    roles = {"wall": walls, "door": [], "window": window + door, "room": [], "column": column}
    plan = plan_core.build_plan(roles, texts)
    s = plan["summary"]
    check("柱子补成墙段：不出推断过道", s["passages"], 0)
    check("柱子补成墙段：一整段墙", s["walls"], 1)
    check("识别到柱", s["columns"], 1)
    check("窗图层上带门弧的一组按门处理", s["doors"], 1)
    check("窗", s["windows"], 1)
    by_type = {o["type"]: o for o in plan["openings"]}
    check("窗按编号 C1515 取高 1500", by_type["window"]["height"], 1500, tol=1)
    check("窗编号", by_type["window"].get("code"), "C1515")
    check("门编号", by_type["door"].get("code"), "M0921")
    check("结构校验", plan_core.validate_plan(plan), [])

    no_col = plan_core.build_plan(dict(roles, column=[]), texts)
    check("不给柱图层时柱位当过道（对照）", no_col["summary"]["passages"], 1)

    for text in ("M1021", "C1815", "FM甲1022", "%%P0.000", "±0.000", "-0.450", "上", "北", "1:100", "首层平面图", "963.80m", "A", "11"):
        check(f"不是房间名：{text}", plan_core.is_label(text), False)
    for text in ("教室", "卫生间", "Lobby"):
        check(f"是房间名：{text}", plan_core.is_label(text), True)
    check("门窗图层上的文字不当房间名", plan_core.is_label("教室", "WINDOW_TEXT"), False)
    check("M1021 = 门 1000×2100", plan_core.parse_opening_code("M1021"), {"code": "M1021", "kind": "door", "width": 1000, "height": 2100})
    check("C1815 = 窗 1800×1500", plan_core.parse_opening_code("C1815")["height"], 1500)


def test_room_region_merged_labels():
    section("泛洪区域里有两个房间名：少了隔墙，两间算成一间，必须标低并报警")
    import plan_core

    def line(a, b):
        return {"layer": "WALL", "type": "LINE", "points": [a, b], "closed": False}

    # 外框 8000×3000（墙厚 200），中间本该有一道隔墙但图上没画；两个“教室”各写在一半里
    walls = []
    for (x0, y0, x1, y1) in ((0, 0, 8000, 0), (0, 3000, 8000, 3000)):
        walls += [line((x0, y0 - 100), (x1, y1 - 100)), line((x0, y0 + 100), (x1, y1 + 100))]
    for x in (0, 8000):
        walls += [line((x - 100, 0), (x - 100, 3000)), line((x + 100, 0), (x + 100, 3000))]
    texts = [
        {"text": "教室", "anchor": (1800, 1500), "point": (2000, 1500), "height": 300, "layer": "PUB_TEXT"},
        {"text": "教室", "anchor": (5800, 1500), "point": (6000, 1500), "height": 300, "layer": "PUB_TEXT"},
    ]
    plan = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": []}, texts)
    check("只得到一间", len(plan["rooms"]), 1)
    check("同名重复 → 置信度低", plan["rooms"][0]["confidence"], "low")
    check("报警提示少了隔墙", any("隔墙" in w for w in plan["warnings"]), True)

    texts[1] = dict(texts[1], text="储藏")
    plan = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": []}, texts)
    check("不同名合并成一个名字", plan["rooms"][0]["name"], "教室/储藏")
    check("不同名 → 置信度中（可能是套间）", plan["rooms"][0]["confidence"], "medium")


def fake_measure(plan):
    """按 plan.json 造一份「建得完全正确」的模型实测结果，用来验证核对逻辑本身。"""
    return {
        "status": "ok",
        "bounds_mm": {"width": plan["bounds"]["width"], "depth": plan["bounds"]["depth"], "height": plan["storey"]["height"]},
        "walls": [
            {"id": w["id"], "length": round(math.dist(w["start"], w["end"]), 1), "thickness": w["thickness"], "height": w["height"]}
            for w in plan["walls"]
        ],
        "openings": [
            {"id": o["id"], "type": o["type"], "wall": o["wall"], "width": o["width"], "sill": o.get("sill", 0), "height": o["height"]}
            for o in plan["openings"]
        ],
        "columns": [{"id": c["id"], "width": c["width"], "depth": c["depth"], "height": c["height"]} for c in plan.get("columns", [])],
        "rooms": [{"id": r["id"], "name": r["name"], "area_m2": r["area_m2"]} for r in plan["rooms"]],
    }


def test_verify_closed_loop():
    section("建模核对闭环：完全一致时报通过，差一处就报出来")
    import plan_verify as pv

    plan = bedroom_plan()
    plan["columns"] = [{"id": "K1", "center": [1000, 1000], "width": 600, "depth": 600, "height": 2800}]
    model = fake_measure(plan)
    passed, issues = pv.compare(plan, model)
    check("完全一致：没有不一致项", issues, [])
    check("通过项数大于 0", passed > 0, True)

    model["walls"][0]["thickness"] = 250
    _, issues = pv.compare(plan, model)
    check("墙厚差 50 能报出来", any("厚度" in text for text in issues), True)

    model = fake_measure(plan)
    model["columns"][0]["width"] = 500
    _, issues = pv.compare(plan, model)
    check("柱截面不对能报出来", any("柱 K1" in text for text in issues), True)

    model = fake_measure(plan)
    model["rooms"][0]["area_m2"] = 13.0
    _, issues = pv.compare(plan, model)
    check("房间面积不对能报出来", any("面积" in text for text in issues), True)


def test_building_levels():
    section("多层：层号解析与标高")
    import plan_building as pb

    check("一层", pb.parse_level("一层平面图"), 1)
    check("负一层", pb.parse_level("负一层平面图"), -1)
    check("十一层", pb.parse_level("十一层平面图"), 11)
    check("首层", pb.parse_level("首层平面图"), 1)
    check("标准层认不出层号", pb.parse_level("标准层平面图"), None)
    check("屋顶层认不出层号", pb.parse_level("屋顶层平面图"), None)
    check("标高：一层为 0", pb.elevation_of(1, 3000), 0)
    check("标高：二层 +层高", pb.elevation_of(2, 3000), 3000)
    check("标高：负一层 -层高", pb.elevation_of(-1, 3000), -3000)


def test_verify_building():
    section("建模核对：多层按层号逐层比对")
    import plan_verify as pv

    plan = bedroom_plan()
    building = {
        "schema": "design-agent/building@1",
        "storey": {"height": 2800},
        "bounds": plan["bounds"],
        "floors": [
            {"level": 1, "name": "一层平面图", "elevation": 0, "plan": plan},
            {"level": 2, "name": "二层平面图", "elevation": 2800, "plan": plan},
        ],
    }
    model = {"status": "ok", "floors": [dict(fake_measure(plan), level="1"), dict(fake_measure(plan), level="2")]}
    _, issues = pv.compare(building, model)
    check("两层都对上：没有不一致项", issues, [])

    model["floors"].pop()
    _, issues = pv.compare(building, model)
    check("少一层能报出来", any("第 2 层" in text for text in issues), True)


def test_columns_and_stairs():
    section("柱与楼梯间：柱输出到 plan.json，楼梯间标成通高洞口")
    import plan_core

    def line(a, b):
        return {"layer": "WALL", "type": "LINE", "points": [a, b], "closed": False}

    walls = []
    for (x0, y0, x1, y1) in ((0, 0, 4000, 0), (0, 3000, 4000, 3000)):
        walls += [line((x0, y0 - 100), (x1, y1 - 100)), line((x0, y0 + 100), (x1, y1 + 100))]
    for x in (0, 4000):
        walls += [line((x - 100, 0), (x - 100, 3000)), line((x + 100, 0), (x + 100, 3000))]
    room = {"layer": "ROOM", "type": "LWPOLYLINE", "closed": True, "points": [(100, 100), (3900, 100), (3900, 2900), (100, 2900)]}
    column = {"layer": "COLUMN", "type": "LWPOLYLINE", "closed": True, "points": [(1900, 1400), (2100, 1400), (2100, 1600), (1900, 1600)]}

    stair = plan_core.build_plan(
        {"wall": walls, "door": [], "window": [], "room": [room], "column": [column]},
        [{"text": "楼梯间", "anchor": (1000, 800), "height": 300, "layer": "ROOM"}],
    )
    check("柱写进 plan.columns", len(stair["columns"]), 1)
    check("柱截面 200×200", (stair["columns"][0]["width"], stair["columns"][0]["depth"]), (200, 200))
    check("柱高取层高", stair["columns"][0]["height"], 2800, tol=1)
    check("楼梯间类型", stair["rooms"][0]["type"], "stair")
    check("结构校验", plan_core.validate_plan(stair), [])

    ordinary = plan_core.build_plan(
        {"wall": walls, "door": [], "window": [], "room": [room], "column": []},
        [{"text": "教室", "anchor": (1000, 800), "height": 300, "layer": "ROOM"}],
    )
    check("普通房间类型", ordinary["rooms"][0]["type"], "room")
    check("没有柱时不输出柱", ordinary["columns"], [])


def test_room_outline_corners():
    section("房间轮廓转角：薄墙凹角不被抹成斜边，L 形转角内侧不被咬一块，前室不是楼梯洞口")
    import plan_core

    def line(a, b):
        return {"layer": "WALL", "type": "LINE", "points": [a, b], "closed": False}

    def wall(x0, y0, x1, y1, t):
        h = t / 2
        if y0 == y1:
            return [line((x0, y0 - h), (x1, y0 - h)), line((x0, y0 + h), (x1, y0 + h))]
        return [line((x0 - h, y0), (x0 - h, y1)), line((x0 + h, y0), (x0 + h, y1))]

    def l_room(t):
        walls = []
        for x0, y0, x1, y1 in ((0, 0, 6000, 0), (0, 6000, 3000, 6000), (0, 0, 0, 6000), (6000, 0, 6000, 3000), (3000, 3000, 6000, 3000), (3000, 3000, 3000, 6000)):
            walls += wall(x0, y0, x1, y1, t)
        texts = [{"text": "客厅", "anchor": (1000, 1000), "point": (1200, 1100), "height": 300, "layer": "T"}]
        return plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": []}, texts)["rooms"][0]

    # 60 厚隔墙：净空 (6000-60)×(3000-60) + (3000-60)×3000 = 26.28㎡
    thin = l_room(60)
    check("薄墙 L 形：面积", thin["area_m2"], 26.28)
    check("薄墙 L 形：6 个顶点（凹角没被拉成斜边）", len(thin["polygon"]), 6)
    # 200 厚：(6000-200)×(3000-200) + (3000-200)×3000 = 24.64㎡
    thick = l_room(200)
    check("200 墙 L 形：面积", thick["area_m2"], 24.64)
    check("200 墙 L 形：6 个顶点（转角内侧没被咬一块）", len(thick["polygon"]), 6)

    check("楼梯间是通高洞口", bool(plan_core.STAIR_ROOM_RE.search("楼梯间")), True)
    check("电梯井是通高洞口", bool(plan_core.STAIR_ROOM_RE.search("电梯井")), True)
    check("消防前室有楼板，不是洞口", bool(plan_core.STAIR_ROOM_RE.search("消防前室")), False)


def test_column_spans():
    section("柱与墙不重叠：墙穿过柱子的区段不出墙体、体积扣掉")
    import plan_core
    import plan_quantity as pq

    def line(a, b, layer):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    # 240 厚墙在 x=4700–5300 被 600×600 的柱子断开
    walls = [line((x0, y), (x1, y), "WALL") for y in (-120, 120) for x0, x1 in ((0, 4700), (5300, 10000))]
    column = [{"layer": "COLUMN", "type": "LWPOLYLINE", "points": [(4700, -300), (5300, -300), (5300, 300), (4700, 300)], "closed": True}]
    plan = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": [], "column": column}, [])
    wall = plan["walls"][0]
    check("仍是一整段墙", len(plan["walls"]), 1)
    check("记下柱区段", wall.get("column_spans"), [[4700, 5300]])
    length = wall["length"]
    expected = (length - 600) * 240 * plan["storey"]["height"] / 1e9
    check("墙体净体积扣掉柱位", round(plan_core.wall_net_volume_mm3(wall, plan["openings"]) / 1e9, 4), round(expected, 4), tol=1e-4)
    check("算量的墙体体积扣掉柱位", pq.compute(plan)["quantities"]["wall_volume"], round(expected, 2))
    check("结构校验", plan_core.validate_plan(plan), [])

    # 柱子只擦到墙边（没把墙厚整个盖住）：不算墙穿柱
    side = [{"layer": "COLUMN", "type": "LWPOLYLINE", "points": [(2000, 100), (2400, 100), (2400, 500), (2000, 500)], "closed": True}]
    plan2 = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": [], "column": column + side}, [])
    check("擦边的柱子不扣墙", plan2["walls"][0].get("column_spans"), [[4700, 5300]])


def test_axes():
    section("轴网：轴号对到轴线，1 轴 × A 轴求原点，同号指向两条线判歧义")
    import plan_core

    def line(a, b, layer="DOTE"):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    def label(text, x, y):
        return {"text": text, "anchor": (x, y), "point": (x, y), "height": 450, "layer": "AXIS_TEXT"}

    grid = [line((1000, -2000), (1000, 9000)), line((7000, -2000), (7000, 9000)), line((-2000, 500), (10000, 500)), line((-2000, 6500), (10000, 6500))]
    texts = [label("1", 1000, 9800), label("2", 7000, 9800), label("A", -2800, 500), label("B", -2800, 6500), label("1", 1000, -2800)]
    lines, ambiguous = plan_core.find_axes(grid, texts, plan_core.DEFAULTS)
    check("认出 4 根轴线", [a["label"] for a in lines], ["1", "2", "A", "B"])
    check("没有歧义", ambiguous, [])
    origin, labels = plan_core.axis_origin(lines)
    check("原点是 1×A", labels, ["1", "A"])
    check("原点 x", origin[0], 1000, tol=1)
    check("原点 y", origin[1], 500, tol=1)

    # 图幅里还有一处局部大样，自己又标了一个“2”，指向另一条线：这个轴号不能用
    extra = grid + [line((20000, -2000), (20000, 9000))]
    lines2, ambiguous2 = plan_core.find_axes(extra, texts + [label("2", 20000, 9800)], plan_core.DEFAULTS)
    check("指向两条线的轴号判歧义", ambiguous2, ["2"])
    check("歧义的轴号不参与", [a["label"] for a in lines2], ["1", "A", "B"])


def test_axis_layer_roles():
    section("图层角色：墙中心线算墙层，不算轴线（认成轴线会整层丢失墙体）")
    import argparse
    import plan_extract

    args = argparse.Namespace(
        wall_layer=None, door_layer=None, window_layer=None, room_layer=None, column_layer=None, axis_layer=None,
        stair_layer=None, railing_layer=None,
    )
    layers = {"WALL": 10, "AXIS": 5, "DOTE": 3, "轴线": 2, "A-GRID": 2, "中心线": 1, "墙中心线": 4, "窗中心线": 2,
              "STAIR": 3, "BALCONY": 2}
    roles = plan_extract.assign_roles(layers, args)
    check("WALL 是墙", roles.get("WALL"), "wall")
    check("AXIS 是轴线", roles.get("AXIS"), "axis")
    check("DOTE 是轴线", roles.get("DOTE"), "axis")
    check("轴线 是轴线", roles.get("轴线"), "axis")
    check("A-GRID 是轴线", roles.get("A-GRID"), "axis")
    check("中心线 是轴线", roles.get("中心线"), "axis")
    check("墙中心线 是墙", roles.get("墙中心线"), "wall")
    check("窗中心线 是窗", roles.get("窗中心线"), "window")
    check("STAIR 是楼梯", roles.get("STAIR"), "stair")
    check("BALCONY 是栏杆", roles.get("BALCONY"), "railing")


def furnish_plan():
    """净空 5800×3800（墙厚 200、中心线在外框上），南墙一樘 900 门，洞口开向房内（+y）。"""
    return {
        "schema": "design-agent/plan@1",
        "bounds": {"width": 6000, "depth": 4000},
        "storey": {"height": 2800},
        "walls": [
            {"id": "W1", "start": [0, 0], "end": [6000, 0], "thickness": 200, "height": 2800},
            {"id": "W2", "start": [6000, 0], "end": [6000, 4000], "thickness": 200, "height": 2800},
            {"id": "W3", "start": [6000, 4000], "end": [0, 4000], "thickness": 200, "height": 2800},
            {"id": "W4", "start": [0, 4000], "end": [0, 0], "thickness": 200, "height": 2800},
        ],
        "openings": [
            {"id": "D1", "wall": "W1", "offset": 2550, "width": 900, "height": 2100, "sill": 0, "type": "door", "style": "swing"},
        ],
        "rooms": [
            {
                "id": "R1",
                "name": "卧室",
                "area_m2": 22.04,
                "confidence": "high",
                "type": "room",
                "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]],
            }
        ],
        "columns": [],
    }


def test_furnish_checks():
    section("家具布置校验：穿墙 / 出房间 / 挡门 / 重叠 / 无效缝隙")
    import plan_furnish as pf

    plan = furnish_plan()
    items = [
        {"id": "F1", "name": "床", "room": "R1", "rect": {"cx": 1500, "cy": 2000, "width": 1500, "depth": 2000}},
        {"id": "F2", "name": "柜", "room": "R1", "rect": {"cx": 0, "cy": 2000, "width": 400, "depth": 1800}},
        {"id": "F3", "name": "桌", "room": "R1", "rect": {"cx": 3000, "cy": 400, "width": 800, "depth": 600}},
        {"id": "F4", "name": "椅A", "room": "R1", "rect": {"cx": 4500, "cy": 3000, "width": 600, "depth": 600}},
        {"id": "F5", "name": "椅B", "room": "R1", "rect": {"cx": 4500, "cy": 3000, "width": 600, "depth": 600}},
        {"id": "F6", "name": "窄柜", "room": "R1", "rect": {"cx": 400, "cy": 2000, "width": 300, "depth": 1200}},
    ]
    findings, placed = pf.check(plan, items, dict(pf.DEFAULTS))
    fails = {(f["check"], f["item"]) for f in findings if f["status"] == "fail"}
    warns = {(f["check"], f["item"]) for f in findings if f["status"] == "warn"}
    check("六件家具都定位了", len(placed), 6)
    check("床没有不满足项", [f for f in findings if f["item"] == "床" and f["status"] == "fail"], [])
    check("柜压进西墙（400×1800 里有 200×1800 在墙内）", ("穿墙", "柜") in fails, True)
    check("柜出房间", ("出房间", "柜") in fails, True)
    check("桌挡住门洞前的通行区", ("挡门", "桌") in fails, True)
    check("完全重合的两件家具报一次重叠", sum(1 for f in findings if f["check"] == "家具重叠"), 1)
    check("窄柜离墙 150 判无效缝隙", ("无效缝隙", "窄柜") in warns, True)
    check("贴墙的桌不算无效缝隙", ("无效缝隙", "桌") in warns, False)

    rotated = pf.rect_polygon(0, 0, 2000, 1000, 90)
    check("旋转 90° 后长边转到 y 方向", round(max(p[1] for p in rotated) - min(p[1] for p in rotated)), 2000)
    check("旋转 90° 后短边转到 x 方向", round(max(p[0] for p in rotated) - min(p[0] for p in rotated)), 1000)

    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "布置.dxf")
        try:
            import ezdxf
        except ImportError:
            print("  ⏭ 跳过 DXF 写出/回读断言：未安装 ezdxf")
        else:
            pf.write_dxf(plan, placed, findings, out)
            doc = ezdxf.readfile(out)
            layers = {layer.dxf.name for layer in doc.layers}
            check("DXF 写出墙 / 房间 / 家具 / 标注四个图层", {"A-WALL", "A-ROOM", "A-FURN", "A-CHECK"} <= layers, True)
            furniture = [e for e in doc.modelspace() if e.dxf.layer == "A-FURN" and e.dxftype() == "LWPOLYLINE"]
            check("DXF 里六件家具轮廓", len(furniture), 6)
            check("DXF 单位是毫米", doc.units, 4)


def test_align_floors():
    section("多层按轴网对齐：外包框变了（加阳台 / 屋顶只剩楼梯间）也不错位")
    import plan_building as pb

    def floor(level, walls, origin_x, origin_y):
        axes = {
            "lines": [
                {"label": "1", "point": [origin_x, 0], "dir": [0.0, 1.0]},
                {"label": "3", "point": [origin_x + 12000, 0], "dir": [0.0, 1.0]},
                {"label": "A", "point": [0, origin_y], "dir": [1.0, 0.0]},
                {"label": "C", "point": [0, origin_y + 9000], "dir": [1.0, 0.0]},
            ]
        }
        plan = {"walls": walls, "columns": [], "rooms": [], "axes": axes, "source": {"origin_offset": [0, 0]}}
        return {"level": level, "name": f"{level}层", "plan": plan}

    # 一层：1 轴在 x=300（外包框左下角为原点）
    first = floor(1, [{"start": [0, 0], "end": [12600, 0]}], 300, 300)
    # 二层多了一个 1500 深的阳台，外包框左下角往外挪了 1500：同一根 1 轴到了 x=1800
    second = floor(2, [{"start": [0, 0], "end": [14100, 0]}], 1800, 1800)
    # 二层有一间房、柱子在房里挖掉一块：平移时这块也要跟着走，否则地面上的洞会挖到别处
    second["plan"]["rooms"] = [{
        "polygon": [[0, 0], [5000, 0], [5000, 3000], [0, 3000]],
        "column_cuts": [{"polygon": [[800, 800], [1200, 800], [1200, 1200], [800, 1200]], "exposed_mm": 800}],
    }]
    warnings, floors = pb.align_floors([first, second])
    check("没有警告", warnings, [])
    check("二层按 1×A 对齐", second["alignment"].get("labels"), ["1", "A"])
    check("二层平移 (-1500, -1500)", second["alignment"].get("offset"), [-1500.0, -1500.0])
    check("二层墙跟着平移", second["plan"]["walls"][0]["start"], [-1500.0, -1500.0])
    check("二层的 1 轴和一层重合", second["plan"]["axes"]["lines"][0]["point"][0], 300.0)
    check("扣柱块跟着平移", second["plan"]["rooms"][0]["column_cuts"][0]["polygon"][0], [-700.0, -700.0])

    # 三层的轴距和基准层不一样（认错了轴）：两处交点算出的平移不一致，退回外包框
    third = floor(3, [{"start": [0, 0], "end": [12600, 0]}], 300, 300)
    third["plan"]["axes"]["lines"][1]["point"][0] = 300 + 15000
    warnings, _ = pb.align_floors([first, third])
    check("轴距不一致时退回外包框", third["alignment"]["method"], "bounds")
    check("并给出警告", any("轴距" in text for text in warnings), True)


def test_room_column_cut():
    section("房间面积扣柱：柱子凸出墙面的部分从地面扣掉，露出的柱边算进周长")
    import plan_core
    import plan_quantity as pq

    def line(a, b):
        return {"layer": "WALL", "type": "LINE", "points": [a, b], "closed": False}

    # 6000×4000 的房间，墙厚 200（中心线在外框上），右下角内侧一根 600×600 柱，凸进房间 500×500
    walls = []
    for y in (0, 4000):
        walls += [line((-100, y - 100), (6100, y - 100)), line((-100, y + 100), (6100, y + 100))]
    for x in (0, 6000):
        walls += [line((x - 100, -100), (x - 100, 4100)), line((x + 100, -100), (x + 100, 4100))]
    column = [{"layer": "COLUMN", "type": "LWPOLYLINE", "points": [(5400, -100), (6100, -100), (6100, 600), (5400, 600)], "closed": True}]
    texts = [{"text": "办公室", "anchor": (2500, 2000), "point": (2700, 2100), "height": 300, "layer": "T"}]
    plan = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": [], "column": column}, texts)
    room = plan["rooms"][0]
    # 净空 5800×3800 = 22.04㎡（x 100–5900，y 100–3900）；柱子落在房间里的部分 x 5400–5900 × y 100–600 = 0.25㎡
    check("扣柱前面积", room.get("gross_area_m2"), 22.04)
    check("扣柱后面积", room["area_m2"], 21.79)
    check("记下扣掉的块", len(room.get("column_cuts", [])), 1)
    check("露在房间里的柱边 500+500 = 1000", room["column_cuts"][0]["exposed_mm"], 1000, tol=1)
    check("结构校验", plan_core.validate_plan(plan), [])
    q = pq.compute(plan)["quantities"]
    check("算量地面按扣柱后", q["floor_area_all"], 21.79)
    # 周长 (5.8+3.8)×2 = 19.2m，再加两条露出来的柱边 0.5+0.5：20.2m
    check("算量周长含柱边", pq.compute(plan)["rooms"][0]["perimeter"], 20.2)

    no_col = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": [], "column": []}, texts)
    check("没有柱时不扣", "column_cuts" in no_col["rooms"][0], False)


def test_roof_levels():
    section("屋顶层 / 机房层：图名里没有层号，排到主体最高层之上")
    import plan_building as pb

    check("屋顶平面图 → 屋顶类 1", pb.roof_rank("屋顶平面图"), 1)
    check("屋面排水平面图 → 1", pb.roof_rank("屋面排水平面图"), 1)
    check("机房层平面图 → 2", pb.roof_rank("机房层平面图"), 2)
    check("机房屋顶平面图 → 3（不被“屋顶”先吃掉）", pb.roof_rank("机房屋顶平面图"), 3)
    check("五层平面图不是屋顶类", pb.roof_rank("五层平面图"), None)
    check("屋顶详图不算", pb.roof_rank("屋顶详图"), None)
    check("立面图不算", pb.roof_rank("南立面图"), None)

    frames = [{"id": "model:frame-%d" % k, "label": label} for k, label in enumerate(["一层平面图", "二层平面图", "机房屋顶平面图", "屋顶平面图", "机房层平面图", "屋顶平面图"], 1)]
    picks = [(1, "frame-1", "一层平面图"), (2, "frame-2", "二层平面图")]
    skipped = []
    roofs = pb.pick_roofs(frames, picks, skipped)
    check("屋顶 → 3 层、机房层 → 4 层、机房屋顶 → 5 层", [(level, frame) for level, frame, _ in roofs], [(3, "frame-4"), (4, "frame-5"), (5, "frame-3")])
    check("重复的屋顶图幅记进 skipped", [frame for _, frame, _ in skipped], ["frame-6"])
    check("没有地上楼层时不排屋顶", pb.pick_roofs(frames, [(-1, "frame-9", "负一层平面图")], []), [])


def test_furnish_columns_and_coordinates():
    section("家具布置校验：压柱、原图坐标")
    import plan_core
    import plan_furnish as pf

    def line(a, b):
        return {"layer": "WALL", "type": "LINE", "points": [a, b], "closed": False}

    # 6000×4000 的房间、墙厚 200，右下角一根 700×700 柱，凸进房间 500×500
    walls = []
    for y in (0, 4000):
        walls += [line((-100, y - 100), (6100, y - 100)), line((-100, y + 100), (6100, y + 100))]
    for x in (0, 6000):
        walls += [line((x - 100, -100), (x - 100, 4100)), line((x + 100, -100), (x + 100, 4100))]
    column = [{"layer": "COLUMN", "type": "LWPOLYLINE", "points": [(5400, -100), (6100, -100), (6100, 600), (5400, 600)], "closed": True}]
    texts = [{"text": "办公室", "anchor": (2500, 2000), "point": (2700, 2100), "height": 300, "layer": "T"}]
    plan = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": [], "column": column}, texts)

    # 房间轮廓是含柱的外轮廓，柱子凸进来的那块不在墙里：只查墙会漏掉，还会误报成「离墙 50 的无效缝隙」
    cabinet = {"id": "F1", "name": "柜子", "rect": {"cx": 5650, "cy": 550, "width": 600, "depth": 600}}
    findings, _ = pf.check(plan, [cabinet], dict(pf.DEFAULTS))
    checks = {(f["check"], f["status"]) for f in findings}
    check("家具压进柱子凸出部分报「压柱」", ("压柱", "fail") in checks, True)
    check("压柱时不再报无效缝隙", ("无效缝隙", "warn") in checks, False)

    desk = {"id": "F2", "name": "桌", "rect": {"cx": 2000, "cy": 2000, "width": 1200, "depth": 600}}
    findings, _ = pf.check(plan, [desk], dict(pf.DEFAULTS))
    check("房间中间的桌没有问题", findings, [])

    # 原图坐标：plan 的原点在原图 (-100, -100)，同一个柜子在原图里是 (5550, 450)
    check("origin_offset", plan["source"]["origin_offset"], [-100, -100])
    drawing = {"id": "F1", "name": "柜子", "rect": {"cx": 5550, "cy": 450, "width": 600, "depth": 600}}
    findings, placed = pf.check(plan, [drawing], dict(pf.DEFAULTS), "drawing")
    check("按原图坐标换算后位置一致", [round(v) for v in pf.centroid(placed[0]["polygon"])], [5650, 550])
    check("按原图坐标同样报压柱", any(f["check"] == "压柱" for f in findings), True)


def test_plan_to_layout():
    section("plan.json → layout.json")
    plan = {
        "schema": "design-agent/plan@1",
        "units": "mm",
        "storey": {"height": 2800},
        "walls": [
            {"id": "W1", "start": [0, 0], "end": [6000, 0], "thickness": 200},
            {"id": "W2", "start": [6000, 0], "end": [6000, 4000], "thickness": 200},
        ],
        "openings": [
            {"id": "D1", "type": "door", "wall": "W1", "offset": 1000, "width": 900},
            {"id": "D2", "type": "window", "wall": "W2", "offset": 500, "width": 1200},
        ],
        "rooms": [
            {"id": "R1", "name": "客厅", "polygon": [[0, 0], [6000, 0], [6000, 4000], [0, 4000]], "area_m2": 24.0}
        ],
    }
    layout = ptl.convert(plan)
    check("墙数", len(layout["walls"]), 2)
    check("洞口数", len(layout["openings"]), 2)
    door, window = layout["openings"]
    check("水平门起点 x", door["x"], 1000)
    check("水平门起点 y", door["y"], 0)
    check("水平门 orient", door["orient"], "h")
    check("水平门 kind", door["kind"], "door")
    check("竖直窗 x", window["x"], 6000)
    check("竖直窗起点 y", window["y"], 500)
    check("竖直窗 orient", window["orient"], "v")
    check("竖直窗 kind", window["kind"], "window")
    room = layout["rooms"][0]
    check("房间外包宽", room["w"], 6000)
    check("房间外包高", room["h"], 4000)
    check("转换后面积", pdx.room_area_m2(room), 24.0)

    # 墙朝负方向画时，洞口起点要取靠左下的那个，否则会画到墙外
    reversed_plan = dict(plan, walls=[{"id": "W1", "start": [6000, 0], "end": [0, 0], "thickness": 200}])
    reversed_layout = ptl.convert(reversed_plan)
    check("反向墙洞口 x", reversed_layout["openings"][0]["x"], 4100)

    # 找不到所属墙的洞口跳过，不让它把整批转换拖挂
    orphan = dict(plan, openings=[{"id": "D9", "type": "door", "wall": "W404", "offset": 0, "width": 900}])
    check("孤立洞口被跳过", len(ptl.convert(orphan)["openings"]), 0)


def test_layout_polygon_rooms():
    section("layout.json 多边形房间")
    l_shape = {"name": "L厅", "points": [[0, 0], [6000, 0], [6000, 3000], [3000, 3000], [3000, 5000], [0, 5000]]}
    check("L 形面积", pdx.room_area_m2(l_shape), 24.0)
    anchor = pdx.room_label_anchor(l_shape)
    check("L 形形心 x", anchor[0], 3000.0)
    check("L 形形心 y", anchor[1], 2666.67)
    check("矩形回退面积", pdx.room_area_m2({"x": 0, "y": 0, "w": 4000, "h": 3000}), 12.0)
    check("矩形回退锚点 x", pdx.room_label_anchor({"x": 0, "y": 0, "w": 4000, "h": 3000})[0], 2000.0)


def test_stairs_railings_roof():
    section("楼梯 / 栏杆 / 屋面：按层高排踏步、阳台无墙边装栏杆、外轮廓出屋面和女儿墙")
    import plan_core
    import plan_building as pb

    def line(a, b, layer="WALL"):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    def wall(x0, y0, x1, y1, t=200):
        h = t / 2
        if y0 == y1:
            return [line((x0 - h, y0 - h), (x1 + h, y0 - h)), line((x0 - h, y0 + h), (x1 + h, y0 + h))]
        return [line((x0 - h, y0 - h), (x0 - h, y1 + h)), line((x0 + h, y0 - h), (x0 + h, y1 + h))]

    # 楼梯间 x 0–6200、y 0–6000（墙中心线），北端有端墙、南端敞开到走廊；走廊南墙在 y=-3000
    walls = wall(0, -3000, 0, 6000) + wall(6200, -3000, 6200, 6000) + wall(0, 6000, 6200, 6000) + wall(0, -3000, 6200, -3000)
    # 踏步线：横线 10 条，间距 280，画在 y 1000–3520
    treads = [line((100, 1000 + 280 * k), (6100, 1000 + 280 * k), "STAIR") for k in range(10)]
    plan = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": [], "stair": treads}, [])
    stairs = plan.get("stairs", [])
    check("认出一部楼梯", len(stairs), 1)
    s = stairs[0]
    check("梯间 6000 宽按双跑", s["type"], "double")
    check("层高 2800 排 16 级", s["risers"], 16)
    check("每级 175", s["riser_height"], 175, tol=0.5)
    check("踏步宽取图上的 280", s["tread"], 280, tol=1)
    check("两跑", len(s["flights"]), 2)
    check("每跑 7 个踏步（第 8 级上到平台）", [len(f["steps"]) for f in s["flights"]], [7, 7])
    check("中间平台顶在半层 1400", s["landings"][0]["z1"], 1400, tol=0.5)
    check("第二跑最后一级到 2625", s["flights"][1]["steps"][-1]["z1"], 2625, tol=0.5)
    # 平台靠北端墙：平台北边 = 端墙内皮（6000-100）；梯间净宽 6100-100 = 6000，平台深 = 梯段宽 (6000-160)/2 = 2920
    land = s["landings"][0]["polygon"]
    ox, oy = plan["source"]["origin_offset"]
    check("平台北边贴端墙内皮", max(p[1] for p in land) + oy, 5900, tol=1)
    check("平台深 = 梯段宽", max(p[1] for p in land) - min(p[1] for p in land), 2920, tol=1)
    check("梯井两侧扶手 + 平台端 + 上层护栏共 4 段", len(s["railings"]), 4)
    hole = s["hole"]
    # 每跑 8 级 7 个踏步宽：梯段长 7×280，洞口 = 平台 + 梯段
    check("洞口北到端墙、南到第一跑起步", round(max(p[1] for p in hole) - min(p[1] for p in hole)), 2920 + 7 * 280, tol=1)
    check("结构校验", plan_core.validate_plan(plan), [])

    # 走廊南墙比端墙远：中间平台不会被放到走廊那头
    check("平台在北头", min(p[1] for p in land) > min(p[1] for p in hole), True)

    # 阳台：三边有墙，南边是栏板（栏杆图层上两条相距 100 的平行线）
    bal_walls = wall(0, 0, 0, 1500) + wall(3000, 0, 3000, 1500) + wall(0, 1500, 3000, 1500)
    rail_lines = [line((100, -50), (2900, -50), "BALCONY"), line((100, 50), (2900, 50), "BALCONY")]
    bal = plan_core.build_plan({"wall": bal_walls, "door": [], "window": [], "room": [], "railing": rail_lines}, [])
    rails = bal.get("railings", [])
    check("两条平行栏板线合成一段栏杆", len(rails), 1)
    if rails:
        check("栏杆高 1050", rails[0]["height"], 1050)
        check("栏杆取两线中线", rails[0]["points"][0][1] - rails[0]["points"][1][1], 0, tol=1)
        check("栏杆长 2800", round(abs(rails[0]["points"][1][0] - rails[0]["points"][0][0])), 2800, tol=1)

    # 阳台房间有闭合轮廓线时：轮廓上没墙的那条边装栏杆
    room_poly = [{"layer": "ROOM", "type": "LWPOLYLINE", "points": [(100, 0), (2900, 0), (2900, 1400), (100, 1400)], "closed": True}]
    texts = [{"text": "阳台", "anchor": (1400, 700), "point": (1500, 700), "height": 300, "layer": "T"}]
    bal2 = plan_core.build_plan({"wall": bal_walls, "door": [], "window": [], "room": room_poly}, texts)
    check("阳台轮廓上没墙的边装栏杆", len(bal2.get("railings", [])), 1)

    # 阳台轮廓直接画在栏杆图层上（天正常见）：压在墙上的三条边不立栏杆，只留南边那条
    outline = [{"layer": "BALCONY", "type": "LWPOLYLINE", "points": [(0, 0), (3000, 0), (3000, 1500), (0, 1500)], "closed": True}]
    bal3 = plan_core.build_plan({"wall": bal_walls, "door": [], "window": [], "room": [], "railing": outline}, [])
    check("栏杆图层上贴墙的边不立栏杆", len(bal3.get("railings", [])), 1)
    if bal3.get("railings"):
        p0, p1 = bal3["railings"][0]["points"][0], bal3["railings"][0]["points"][1]
        check("只留南边那条水平边", [round(p0[1] - p1[1]), round(abs(p1[0] - p0[0]))], [0, 3000])

    # 屋面：L 形外墙，外轮廓沿墙外皮
    l_walls = []
    for x0, y0, x1, y1 in ((0, 0, 6000, 0), (0, 6000, 3000, 6000), (0, 0, 0, 6000), (6000, 0, 6000, 3000), (3000, 3000, 6000, 3000), (3000, 3000, 3000, 6000)):
        l_walls += wall(x0, y0, x1, y1)
    roofed = plan_core.build_plan({"wall": l_walls, "door": [], "window": [], "room": []}, [])
    roof = roofed.get("roof")
    check("有屋面", bool(roof), True)
    if roof:
        # 外皮 6200×6200，缺掉右上角外皮以外的 3000×3000（x、y 都从 3200 到 6200）
        check("屋面外轮廓 = 墙外皮围成的 L 形", round(plan_core.polygon_area(roof["outline"]) / 1e6, 2), round((6200 * 6200 - 3000 * 3000) / 1e6, 2))
        check("L 形 6 条边各一段女儿墙", len(roof["parapets"]), 6)
        check("女儿墙厚取外墙厚", roof["parapets"][0]["thickness"], 200)

    # 多层对齐平移时楼梯、屋面跟着走
    moved = json.loads(json.dumps(plan))
    pb.translate_plan(moved, 1000, -500)
    check("平移后楼梯洞口跟着走", moved["stairs"][0]["hole"][0], [plan["stairs"][0]["hole"][0][0] + 1000, plan["stairs"][0]["hole"][0][1] - 500])
    check("平移后扶手 z 不变", moved["stairs"][0]["railings"][0]["points"][0][2], plan["stairs"][0]["railings"][0]["points"][0][2])
    check("平移后屋面跟着走", moved["roof"]["outline"][0][0], plan["roof"]["outline"][0][0] + 1000)


def test_plan_revise():
    section("人工审核合入：按改过的墙重算房间 / 门窗 / 楼梯，输出修订记录")
    import plan_core
    import plan_revise as prv

    def line(a, b, layer="WALL"):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    def wall(x0, y0, x1, y1, t=200):
        h = t / 2
        if y0 == y1:
            return [line((x0 - h, y0 - h), (x1 + h, y0 - h)), line((x0 - h, y0 + h), (x1 + h, y0 + h))]
        return [line((x0 - h, y0 - h), (x0 - h, y1 + h)), line((x0 + h, y0 - h), (x0 + h, y1 + h))]

    # 两间 4000×3000 的房（墙中心线），中间一道隔墙；南墙上一樘门
    walls = wall(0, 0, 8000, 0) + wall(0, 3000, 8000, 3000) + wall(0, 0, 0, 3000) + wall(8000, 0, 8000, 3000) + wall(4000, 0, 4000, 3000)
    texts = [
        {"text": "卧室", "anchor": (2000, 1500), "point": (2000, 1500), "height": 300, "layer": "T"},
        {"text": "书房", "anchor": (6000, 1500), "point": (6000, 1500), "height": 300, "layer": "T"},
    ]
    base = plan_core.build_plan({"wall": walls, "door": [], "window": [], "room": []}, texts)
    areas = sorted(r["area_m2"] for r in base["rooms"])
    check("基准：两间各 3.8×2.8", areas, [10.64, 10.64])

    same, report = prv.revise(json.loads(json.dumps(base)), json.loads(json.dumps(base)))
    check("不改：没有修订", report["revisions"], [])
    check("不改：房间面积不变", sorted(r["area_m2"] for r in same["rooms"]), areas)
    check("不改：带审核标记", same["review"]["status"], "confirmed")

    def partition(plan):
        # plan 坐标以墙外皮左下角为原点：中心线 x=4000 的隔墙在 plan 里是 x=4100
        return next(w for w in plan["walls"] if abs(w["start"][0] - w["end"][0]) < 1 and 4000 < w["start"][0] < 4200)

    # 删掉中间隔墙：两间并成一间，名字合并、置信度降为中、报警
    edited = json.loads(json.dumps(base))
    pid = partition(edited)["id"]
    edited["walls"] = [w for w in edited["walls"] if w["id"] != pid]
    merged, report = prv.revise(json.loads(json.dumps(base)), edited)
    check("删隔墙：修订记录", report["text"], ["删除墙 %s" % pid])
    check("删隔墙：并成一间", len(merged["rooms"]), 1)
    check("删隔墙：名字合并", merged["rooms"][0]["name"], "卧室/书房")
    check("删隔墙：面积 7.8×2.8", merged["rooms"][0]["area_m2"], 21.84)
    check("删隔墙：报警", any("合成了一间" in w for w in report["warnings"]), True)

    # 加一扇门（编辑框给的是临时 id），再把它改成窗
    edited = json.loads(json.dumps(base))
    south = next(w for w in edited["walls"] if abs(w["start"][1] - w["end"][1]) < 1 and w["start"][1] < 500)
    edited["openings"].append({"id": "new-D-1", "type": "door", "wall": south["id"], "offset": 1000, "width": 900, "height": 2100, "sill": 0, "manual": True})
    with_door, report = prv.revise(json.loads(json.dumps(base)), edited)
    door = next(o for o in with_door["openings"] if o.get("manual"))
    check("新门换成正式编号", door["id"], "D1")
    check("新门挂在南墙", door["wall"], south["id"])
    check("修订记录写新增门", report["text"][0].startswith("新增门窗 D1"), True)
    edited2 = json.loads(json.dumps(with_door))
    for o in edited2["openings"]:
        if o["id"] == "D1":
            o.update({"type": "window", "sill": 900, "height": 1500})
    as_window, report = prv.revise(with_door, edited2)
    check("门改窗：修订记录", "门 → 窗" in report["text"][0], True)
    check("门改窗：窗数 1", as_window["summary"]["windows"], 1)

    # 墙改短：落在墙外的门删掉并报警
    edited3 = json.loads(json.dumps(with_door))
    for w in edited3["walls"]:
        if w["id"] == south["id"]:
            w["end"] = [w["start"][0] + 800, w["start"][1]] if w["end"][0] > w["start"][0] else [w["start"][0] - 800, w["start"][1]]
    shortened, report = prv.revise(with_door, edited3)
    check("墙改短：门被删", any(o["id"] == "D1" for o in shortened["openings"]), False)
    check("墙改短：报警", any("D1 落在墙" in w for w in report["warnings"]), True)

    # 手拖房间轮廓：保留手画轮廓，不按墙重算
    edited4 = json.loads(json.dumps(base))
    room = edited4["rooms"][0]
    xs = [p[0] for p in room["polygon"]]
    ys = [p[1] for p in room["polygon"]]
    room["polygon"] = [[min(xs), min(ys)], [min(xs) + 2000, min(ys)], [min(xs) + 2000, min(ys) + 2000], [min(xs), min(ys) + 2000]]
    room["manual_polygon"] = True
    manual, report = prv.revise(json.loads(json.dumps(base)), edited4)
    kept = next(r for r in manual["rooms"] if r["id"] == room["id"])
    check("手改轮廓：面积 2×2", kept["area_m2"], 4.0)
    check("手改轮廓：来源 manual", kept["source"], "manual")

    # 新加房间名（只有种子点）：按墙泛洪出轮廓
    edited5 = json.loads(json.dumps(merged))
    edited5["rooms"].append({"id": "new-R-1", "name": "储藏", "seed": [1000, 1000], "polygon": []})
    # 把隔墙加回来，储藏落在左半间
    edited5["walls"].append({"id": "new-W-1", "start": [4100, 100], "end": [4100, 3100], "thickness": 200, "manual": True})
    split, report = prv.revise(merged, edited5)
    names = sorted(r["name"] for r in split["rooms"])
    check("加回隔墙 + 新房间名：两间", len(split["rooms"]), 2)
    check("新房间按墙泛洪出 3.8×2.8", next(r for r in split["rooms"] if r["name"] == "储藏")["area_m2"], 10.64)
    check("新墙换成正式编号", any(w["id"] == "W6" for w in split["walls"]), True)
    check("结构校验", plan_core.validate_plan(split), [])


def test_pitched_roof():
    section("坡屋面：檐口轮廓 + 屋脊 → 坡面 / 斜脊 / 山墙，高度场逐点核对")
    rect = [(0, 0), (8000, 0), (8000, 12000), (0, 12000)]
    k30 = math.tan(math.radians(30))

    def analytic(p, edges, pitch_deg):
        kk = math.tan(math.radians(pitch_deg))
        vals = []
        for a, b in edges:
            d = pr._unit(pr._sub(b, a))
            n = (-d[1], d[0])
            vals.append(kk * ((p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1]))
        return min(vals)

    def worst_error(result, edges, pitch_deg, points):
        return max(abs(pr.surface_height(p, result) - analytic(p, edges, pitch_deg)) for p in points)

    # 四坡：脊沿长边居中，高 = 半宽 × tan30
    hip, warn = pr.roof_faces(rect, form="hip", pitch=30)
    check("四坡 4 块面", len(hip["faces"]), 4)
    check("四坡面积 = 轮廓面积", hip["area_m2"], 96.0, tol=0.1)
    check("屋脊高 4000×tan30", round(hip["ridge"][0][2], 1), round(4000 * k30, 1), tol=0.5)
    check("屋脊沿长边", sorted([round(hip["ridge"][0][1]), round(hip["ridge"][1][1])]), [4000, 8000])
    check("4 条斜脊 + 1 条屋脊", sorted(c["kind"] for c in hip["creases"]), ["hip", "hip", "hip", "hip", "ridge"])
    check("四坡没有山墙", len(hip["gables"]), 0)
    check("四坡没有警告", warn, [])
    hip_edges = [(rect[i], rect[(i + 1) % 4]) for i in range(4)]
    check(
        "四坡高度场逐点吻合（解析解）",
        round(worst_error(hip, hip_edges, 30, [(1000, 1000), (4000, 4000), (4000, 8000), (7000, 11000), (500, 6000)]), 3),
        0.0,
        tol=0.01,
    )

    # 双坡：两块面 + 两端山墙，只有和屋脊平行的两条边起坡
    gable, _ = pr.roof_faces(rect, form="gable", pitch=30, ridge=[(0, 6000), (8000, 6000)])
    check("双坡 2 块面", len(gable["faces"]), 2)
    check("双坡 2 面山墙", len(gable["gables"]), 2)
    check("双坡脊高 6000×tan30", round(gable["ridge"][0][2], 1), round(6000 * k30, 1), tol=0.5)
    gable_edges = [(rect[0], rect[1]), (rect[2], rect[3])]
    check(
        "双坡高度场逐点吻合",
        round(worst_error(gable, gable_edges, 30, [(1000, 1000), (4000, 6000), (7000, 11000), (2000, 3000)]), 3),
        0.0,
        tol=0.01,
    )

    # 单坡：一块面
    shed, _ = pr.roof_faces(rect, form="shed", pitch=15, ridge=[(0, 6000), (8000, 6000)])
    check("单坡 1 块面", len(shed["faces"]), 1)

    # 挑檐：轮廓外扩后面积变大
    over, _ = pr.roof_faces(rect, form="hip", pitch=30, overhang=600)
    check("挑檐 600 后面积 9200×13200", over["area_m2"], round(9200 * 13200 / 1e6, 2), tol=0.2)

    # 凹轮廓：某条边的斜面在它外侧时失效，按这个条件裁剪后覆盖完整、高度仍然精确
    L = [(0, 0), (10000, 0), (10000, 6000), (6000, 6000), (6000, 12000), (0, 12000)]
    lres, lwarn = pr.roof_faces(L, form="hip", pitch=30)
    check("L 形面积 = 轮廓面积", lres["area_m2"], 96.0, tol=0.1)
    check("L 形没有警告", lwarn, [])
    lring = pr.clean_ring(L)
    lplanes = pr._planes(
        [{"start": lring[i], "end": lring[(i + 1) % len(lring)]} for i in range(len(lring))], math.radians(30)
    )

    def active_height(p):
        vals = [pr._height(q, p) for q in lplanes]
        return min(v for v in vals if v >= -1e-6)

    check(
        "L 形高度场逐点吻合（凹角处取有效斜面）",
        round(max(abs(pr.surface_height(p, lres) - active_height(p)) for p in [(5900, 5900), (5000, 9000), (1500, 2500), (9000, 3000), (3000, 10000)]), 3),
        0.0,
        tol=0.01,
    )
    check("L 形凹角处屋面很低（不是按最远墙算）", round(pr.surface_height((5900, 5900), lres), 1), round(100 * k30, 1), tol=0.5)

    # plan_revise 接入：审核后按人工给的轮廓 / 屋脊重算坡面，派生字段全部覆盖
    import plan_revise as pv

    blocks = [{"outline": rect, "ridge": [[0, 6000], [8000, 6000]], "form": "gable", "pitch": 30, "overhang": 0}]
    rebuild_warnings = []
    rebuilt = pv._rebuild_roofs(blocks, rebuild_warnings)
    check("revise 重算：2 块坡面", len(rebuilt[0]["faces"]), 2)
    check("revise 重算：2 面山墙", len(rebuilt[0]["gables"]), 2)
    check("revise 保留人工输入的形式和坡度", [rebuilt[0]["form"], rebuilt[0]["pitch"]], ["gable", 30])
    check("revise 算出屋脊线", len(rebuilt[0]["ridge_line"]), 2)
    check("revise 没有警告", rebuild_warnings, [])

    # 审核框交回的块带 id：确认后要保留，不然再打开编辑框就选中不了、撤销也对不上
    with_id = pv._rebuild_roofs(
        [{"id": "RF1", "name": "主楼", "outline": rect, "ridge": None, "form": "hip", "pitch": 30, "overhang": 0}], []
    )
    check("revise 保留屋顶 id", with_id[0].get("id"), "RF1")
    check("revise 保留屋顶名", with_id[0].get("name"), "主楼")

    # 只加了块、还没画轮廓的：确认时跳过并报警，不留在 plan 里
    skip_warnings = []
    skipped = pv._rebuild_roofs([{"id": "RF2", "name": "附楼", "outline": [], "form": "hip", "pitch": 30}], skip_warnings)
    check("没画轮廓的块被跳过", skipped, [])
    check("没画轮廓时报警", any("附楼" in w and "轮廓" in w for w in skip_warnings), True)

    # 修订记录要能看出屋顶改了哪一项
    base_plan = {"roofs": [{"id": "RF1", "name": "主楼", "outline": rect, "ridge": None, "form": "hip", "pitch": 30, "overhang": 0}]}
    edited_plan = {"roofs": [{"id": "RF1", "name": "主楼", "outline": rect, "ridge": [[0, 6000], [8000, 6000]], "form": "gable", "pitch": 35, "overhang": 600}]}
    roof_revs = [x for x in pv.diff_plans(base_plan, edited_plan) if x["kind"] == "roof"]
    check("屋顶改动进修订记录", len(roof_revs), 1)
    check("屋顶修订写明屋脊/形式/坡度/挑檐", all(k in roof_revs[0]["detail"] for k in ("屋脊", "双坡", "坡度", "挑檐")), True)
    check("屋顶修订不出现在没改的块上", [x for x in pv.diff_plans(base_plan, base_plan) if x["kind"] == "roof"], [])

    # 多层对齐平移：轮廓、屋脊、坡面、山墙一起走
    import plan_building as pb

    moved = json.loads(json.dumps({"roofs": rebuilt, "walls": []}))
    pb.translate_plan(moved, 1000, -500)
    check("平移后轮廓跟着走", moved["roofs"][0]["outline"][0], [rebuilt[0]["outline"][0][0] + 1000, rebuilt[0]["outline"][0][1] - 500])
    check("平移后屋脊跟着走", moved["roofs"][0]["ridge"][0], [rebuilt[0]["ridge"][0][0] + 1000, rebuilt[0]["ridge"][0][1] - 500])
    check("平移后坡面顶点跟着走", moved["roofs"][0]["faces"][0][0][0], rebuilt[0]["faces"][0][0][0] + 1000)
    check("平移后山墙 z 不变", moved["roofs"][0]["gables"][0][2][2], rebuilt[0]["gables"][0][2][2])


def test_pitched_roof_concave():
    section("坡屋面：凹轮廓（L / T / U / 十字 / 凸字）连续、不重叠，和「矩形四坡顶相交」逐点一致")
    k30 = math.tan(math.radians(30))
    shapes = {
        "L": [(0, 0), (10000, 0), (10000, 5000), (5000, 5000), (5000, 10000), (0, 10000)],
        "T": [(4000, 0), (6000, 0), (6000, 6000), (10000, 6000), (10000, 10000), (0, 10000), (0, 6000), (4000, 6000)],
        "U": [(0, 0), (10000, 0), (10000, 10000), (7000, 10000), (7000, 4000), (3000, 4000), (3000, 10000), (0, 10000)],
        "十字": [(4000, 0), (6000, 0), (6000, 4000), (10000, 4000), (10000, 6000), (6000, 6000), (6000, 10000), (4000, 10000), (4000, 6000), (0, 6000), (0, 4000), (4000, 4000)],
        "凸字": [(0, 0), (12000, 0), (12000, 8000), (7000, 8000), (7000, 10000), (5000, 10000), (5000, 8000), (0, 8000)],
    }
    # 正交轮廓的四坡顶 = 轮廓里每个极大矩形各做一个四坡顶取最高：h = max_矩形 min(到四边距离) × tan
    rects = {
        "L": [(0, 10000, 0, 5000), (0, 5000, 0, 10000)],
        "T": [(0, 10000, 6000, 10000), (4000, 6000, 0, 10000)],
        "U": [(0, 10000, 0, 4000), (0, 3000, 0, 10000), (7000, 10000, 0, 10000)],
        "十字": [(0, 10000, 4000, 6000), (4000, 6000, 0, 10000)],
        "凸字": [(0, 12000, 0, 8000), (5000, 7000, 0, 10000)],
    }

    def ref(p, rs):
        best = 0.0
        for x0, x1, y0, y1 in rs:
            if x0 <= p[0] <= x1 and y0 <= p[1] <= y1:
                best = max(best, min(p[0] - x0, x1 - p[0], p[1] - y0, y1 - p[1]))
        return best * k30

    for name, poly in shapes.items():
        res, warn = pr.roof_faces(poly, form="hip", pitch=30)
        ring = pr.clean_ring(poly)
        area = abs(pr.polygon_area(ring)) / 1e6
        check(f"{name} 坡面面积 = 轮廓面积（不重叠）", res["area_m2"], round(area, 2), tol=0.05)
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        worst, multi, jump = 0.0, 0, 0.0
        n = 40
        for i in range(n):
            for j in range(n):
                q = (min(xs) + (max(xs) - min(xs)) * (i + 0.37) / n, min(ys) + (max(ys) - min(ys)) * (j + 0.61) / n)
                if not pr.point_in_polygon(q, ring):
                    continue
                hits = [f for f in res["faces"] if pr.point_in_polygon(q, [(v[0], v[1]) for v in f["polygon"]])]
                multi += len(hits) != 1
                h = pr.surface_height(q, res)
                worst = max(worst, abs(h - ref(q, rects[name])))
                q2 = (q[0] + 40, q[1])
                if pr.point_in_polygon(q2, ring):
                    jump = max(jump, abs(pr.surface_height(q2, res) - h))
        check(f"{name} 每点恰好一块坡面", multi, 0)
        check(f"{name} 高度和相交四坡顶一致", round(worst, 1), 0.0, tol=0.5)
        check(f"{name} 屋面连续（40mm 内高差不超过坡度）", jump <= 40 * k30 + 0.5, True)
        reflex = sum(
            1
            for k in range(len(ring))
            if (ring[k][0] - ring[k - 1][0]) * (ring[(k + 1) % len(ring)][1] - ring[k][1])
            - (ring[k][1] - ring[k - 1][1]) * (ring[(k + 1) % len(ring)][0] - ring[k][0])
            < 0
        )
        check(f"{name} 每个凹角一条天沟", sum(c["kind"] == "valley" for c in res["creases"]), reflex)
        check(f"{name} 没有警告", warn, [])

    t_res, _ = pr.roof_faces(shapes["T"], form="hip", pitch=30)
    check("T 形横条屋脊是一整条（不被天沟切断）", sorted(round(p[0]) for p in t_res["ridge"]), [2000, 8000])

    # 双坡 / 单坡 + 凹轮廓：一条脊盖不住，要报警让人分块
    _, gw = pr.roof_faces(shapes["L"], form="gable", pitch=30, ridge=[(0, 2500), (10000, 2500)])
    check("双坡用在 L 形上报警", any("凹角" in w for w in gw), True)

    # 山墙：立在外墙线上，三角形不出重合点（SketchUp add_face 遇到重合点会报错，整块屋顶被回滚）
    rect = [(0, 0), (12000, 0), (12000, 8000), (0, 8000)]
    for over in (0, 600):
        g, _ = pr.roof_faces(rect, form="gable", pitch=30, ridge=[(0, 4000), (12000, 4000)], overhang=over)
        pts_ok = all(
            math.dist(poly["polygon"][i - 1], poly["polygon"][i]) > 1.0 for poly in g["gables"] for i in range(len(poly["polygon"]))
        )
        check(f"双坡山墙没有重合点（挑檐 {over}）", pts_ok, True)
        check(f"双坡山墙是三角形（挑檐 {over}）", [len(x["polygon"]) for x in g["gables"]], [3, 3])
        check(f"山墙立在外墙线 x=0 / 12000 上（挑檐 {over}）", sorted({round(x["polygon"][0][0]) for x in g["gables"]}), [0, 12000])
        check(f"山墙尖 = 半跨×tan30（挑檐 {over}）", round(max(p[2] for x in g["gables"] for p in x["polygon"]), 1), round(4000 * k30, 1), tol=0.5)
    s, _ = pr.roof_faces(rect, form="shed", pitch=15, ridge=[(0, 8000), (12000, 8000)])
    check("单坡：两侧三角山墙 + 高侧矩形墙", sorted(len(x["polygon"]) for x in s["gables"]), [3, 3, 4])

    # 挑檐：外墙线处屋面 = 层顶（z=0），檐口外沿往下落 overhang×tan，外墙顶和屋面板之间不留缝
    over, _ = pr.roof_faces(rect, form="hip", pitch=30, overhang=600)
    check("挑檐时外墙线处屋面 z=0", round(pr.surface_height((6000, 1), over), 0), 1.0, tol=1.0)
    check("挑檐外沿 z = -600×tan30", round(over["outline"][0][2], 1), round(-600 * k30, 1), tol=0.5)
    check("挑檐后屋脊高不变", round(over["ridge"][0][2], 1), round(4000 * k30, 1), tol=0.5)


def test_roof_fixtures():
    section("坡屋面 fixture：SketchUp 实测清单用的三份合成平面，几何数值和 expected.json 一致")
    fixtures = ROOT / "scripts" / "fixtures" / "roof"
    cases = json.loads((fixtures / "expected.json").read_text(encoding="utf-8"))["cases"]
    for stem, want in cases.items():
        path = fixtures / ("%s.plan.json" % stem)
        check("%s 有测试文件" % stem, path.exists(), True)
        if not path.exists():
            continue
        block = (json.loads(path.read_text(encoding="utf-8")).get("roofs") or [{}])[0]
        res, warnings = pr.roof_faces(
            block["outline"],
            form=block.get("form") or "hip",
            pitch=float(block.get("pitch") or 30),
            ridge=block.get("ridge"),
            overhang=float(block.get("overhang") or 0),
        )
        check("%s 坡面数" % stem, len(res["faces"]), want["panels"])
        check("%s 山墙数" % stem, len(res["gables"]), want["gables"])
        check("%s 屋脊高" % stem, round(res["ridge"][0][2], 1), want["ridge_h"], tol=0.2)
        check("%s 没有警告" % stem, warnings, [])
        # bottom_mm / top_mm 是 SketchUp 里量出来的（含板厚），由 docs/sketchup-test.md 第 5.5 步核对


def test_stair_layout_invariants():
    section("楼梯排布：没给入口时，直跑梯正好占满到 far")
    import plan_vertical as pvv

    stair, warnings = pvv.layout_stair("y", 0.0, 1400.0, None, 6000.0, 1, 270.0, 3000.0)
    ys = [p[1] for step in stair["flights"][0]["steps"] for p in step["polygon"]]
    check("直跑梯顶步落在 far", round(max(ys), 1), 6000.0, tol=1.0)
    check("直跑梯洞口到 far", round(max(p[1] for p in stair["hole"]), 1), 6000.0, tol=1.0)
    check("直跑梯没有「放不下」警告", [w for w in warnings if "放不下" in w], [])


def test_package_a():
    section("包 A：精细门窗分格 / 飘窗 / 多样式栏板 / 挑空区（Python + Ruby 桩件闭环）")
    import shutil
    import subprocess
    import tempfile
    import plan_codecheck as pc
    import plan_core
    import plan_opening as po
    import plan_quantity as pq
    import plan_revise as prv
    import plan_verify as pv

    # 1. 门窗编号与子样式解析
    check("PC1815 识别为飘窗", po.parse_opening_code("PC1815"), {"code": "PC1815", "kind": "window", "width": 1800, "height": 1500, "window_style": "bay", "sill": 500, "bay_depth": 600})
    check("LC2424 识别为落地窗", po.parse_opening_code("LC2424"), {"code": "LC2424", "kind": "window", "width": 2400, "height": 2400, "sill": 0})
    check("GC1206 识别为高窗", po.parse_opening_code("GC1206"), {"code": "GC1206", "kind": "window", "width": 1200, "height": 600, "sill": 1600})
    check("BC1512 识别为百叶窗", po.parse_opening_code("BC1512"), {"code": "BC1512", "kind": "window", "width": 1500, "height": 1200, "window_style": "louver"})
    check("MQ3628 识别为幕墙", po.parse_opening_code("MQ3628"), {"code": "MQ3628", "kind": "window", "width": 3600, "height": 2800, "window_style": "curtain", "sill": 0})
    check("TLM1821 识别为推拉门", po.parse_opening_code("TLM1821"), {"code": "TLM1821", "kind": "door", "width": 1800, "height": 2100, "door_style": "sliding"})
    check("纯数字不当门窗编号", po.parse_opening_code("2026"), None)

    def line(a, b, layer="WALL"):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    def wall(x0, y0, x1, y1, t=200):
        h = t / 2
        if y0 == y1:
            return [line((x0 - h, y0 - h), (x1 + h, y0 - h)), line((x0 - h, y0 + h), (x1 + h, y0 + h))]
        return [line((x0 - h, y0 - h), (x0 - h, y1 + h)), line((x0 + h, y0 - h), (x0 + h, y1 + h))]

    # 2. 图上外挑飘窗 + 双开门 + 复式挑空区（二层一半卧室、一半客厅上空，中间无隔墙时用房间轮廓，有半道栏杆边）
    walls = (
        wall(0, 0, 8000, 0)
        + wall(0, 5000, 8000, 5000)
        + wall(0, 0, 0, 5000)
        + wall(8000, 0, 8000, 5000)
        + wall(4000, 2000, 4000, 5000)
    )
    # 南墙 (y=0) 上画一扇往南外挑 650mm 的飘窗（x=1200..3000，墙内线 + 外挑框 y=-750）
    bay_geom = [
        line((1200, -50), (3000, -50), "WINDOW"),
        line((1200, 50), (3000, 50), "WINDOW"),
        line((1200, -100), (1200, -750), "WINDOW"),
        line((1200, -750), (3000, -750), "WINDOW"),
        line((3000, -750), (3000, -100), "WINDOW"),
    ]
    # 北墙双开门 M1621
    arc_l = {"layer": "DOOR", "type": "ARC", "points": [(5200, 5000), (5200, 4200), (6000, 5000)], "center": (5200, 5000), "radius": 800, "ends": [(5200, 4200), (6000, 5000)], "closed": False}
    arc_r = {"layer": "DOOR", "type": "ARC", "points": [(6800, 5000), (6800, 4200), (6000, 5000)], "center": (6800, 5000), "radius": 800, "ends": [(6800, 4200), (6000, 5000)], "closed": False}
    room_polys = [
        {"layer": "ROOM", "type": "LWPOLYLINE", "points": [(100, 100), (3900, 100), (3900, 4900), (100, 4900)], "closed": True},
        {"layer": "ROOM", "type": "LWPOLYLINE", "points": [(4100, 100), (7900, 100), (7900, 4900), (4100, 4900)], "closed": True},
    ]
    texts = [
        {"text": "客厅上空", "anchor": (2000, 2500), "point": (2000, 2500), "height": 300, "layer": "T"},
        {"text": "主卧", "anchor": (6000, 2500), "point": (6000, 2500), "height": 300, "layer": "T"},
        {"text": "M1621", "anchor": (6000, 5200), "point": (6000, 5200), "height": 200, "layer": "T"},
    ]
    plan = plan_core.build_plan({"wall": walls, "door": [arc_l, arc_r], "window": bay_geom, "room": room_polys}, texts, options={"storey_height": 3000})
    win = next(o for o in plan["openings"] if o["type"] == "window")
    door = next(o for o in plan["openings"] if o["type"] == "door")
    void_rm = next(r for r in plan["rooms"] if r["name"] == "客厅上空")
    bed_rm = next(r for r in plan["rooms"] if r["name"] == "主卧")

    check("几何识别出飘窗样式", win.get("window_style"), "bay")
    check("几何量出飘窗挑深 650", win.get("bay_depth"), 650)
    check("飘窗默认低窗台 500", win.get("sill"), 500)
    check("双开门 leaves=2", door.get("leaves"), 2)
    check("挑空区 type=void", void_rm["type"], "void")
    check("挑空区不计地面面积", void_rm["area_m2"], 0.0)
    check("挑空区记录轮廓面积", void_rm.get("void_area_m2"), round(3.8 * 4.8, 2))
    check("挑空区不触发覆盖率不足报警", any("只占外包面积" in w for w in plan["warnings"]), False)
    # 挑空区在 x=4000, y=100..2000 处没有墙，应自动补一段玻璃护栏
    check("挑空临空边自动补玻璃护栏", any(rl.get("style") == "glass" for rl in plan.get("railings", [])), True)

    q = pq.compute(plan)["quantities"]
    check("算量不含挑空区地面", q["floor_area_all"], bed_rm["area_m2"])
    check("算量房间数只计实房间", q["room_count"], 1)

    rules = json.loads((SCRIPTS / "plan_rules.residential.json").read_text(encoding="utf-8"))
    findings = pc.check(plan, rules)
    check("规范初查不把挑空当 0㎡ 客厅判挂", [f for f in findings if f["location"] == "客厅上空"], [])

    # revise 保留栏杆样式切换与门窗样式修改
    edited = json.loads(json.dumps(plan))
    edited["railings"][0]["style"] = "solid"
    revised, rep = prv.revise(plan, edited)
    check("revise 记录栏杆样式修改", any("样式 glass → solid" in t for t in rep["text"]), True)

    # 3. Ruby SketchUp API 桩件：验证飘窗、分格窗、双开门、多样式栏板、挑空楼板与 plan_verify 闭环
    if shutil.which("ruby"):
        rb_path = (ROOT / "resources" / "skills" / "sketchup" / "scripts" / "plan_builder.rb").as_posix()
        with tempfile.TemporaryDirectory() as td:
            p_file = Path(td) / "pkg_a.plan.json"
            p_file.write_text(json.dumps(revised, ensure_ascii=False), encoding="utf-8")
            stub = f"""
require 'json'
module Geom
  class Point3d
    attr_accessor :x, :y, :z
    def initialize(x=0, y=0, z=0); @x=x.to_f; @y=y.to_f; @z=z.to_f; end
    def offset(v, dist=1.0); len = Math.sqrt(v.x**2 + v.y**2 + v.z**2); Point3d.new(@x + v.x/len*dist, @y + v.y/len*dist, @z + v.z/len*dist); end
  end
  class Vector3d
    attr_accessor :x, :y, :z
    def initialize(x=0, y=0, z=0); @x=x.to_f; @y=y.to_f; @z=z.to_f; end
  end
  class BoundingBox
    attr_accessor :min, :max
    def initialize(min=Point3d.new, max=Point3d.new); @min=min; @max=max; end
    def width; @max.x - @min.x; end
    def height; @max.y - @min.y; end
    def depth; @max.z - @min.z; end
    def center; Point3d.new((@min.x+@max.x)/2, (@min.y+@max.y)/2, (@min.z+@max.z)/2); end
    def diagonal; Math.sqrt(width**2 + height**2 + depth**2); end
  end
end
module Sketchup
  NEXT_ID = [1]
  class Color; def initialize(*_); end; end
  class Material; attr_accessor :color, :alpha, :name; def initialize(n); @name=n; end; end
  class Materials < Array
    def [](k); k.is_a?(String) ? find {{ |m| m.name == k }} : super; end
    def add(n); m = Material.new(n); self << m; m; end
  end
  class Layer; attr_accessor :name; def initialize(n); @name=n; end; end
  class Layers < Array
    def [](k); k.is_a?(String) ? find {{ |l| l.name == k }} : super; end
    def add(n); l = Layer.new(n); self << l; l; end
  end
  class Vertex; attr_reader :position; def initialize(p); @position=p; end; end
  class Face
    attr_accessor :material, :back_material, :pts, :valid_flag, :owner
    def initialize(pts, owner)
      @pts = pts; @owner = owner; @valid_flag = true
      @normal = compute_normal
    end
    def compute_normal
      nx = ny = nz = 0.0
      @pts.each_with_index do |p, i|
        q = @pts[(i+1)%@pts.length]
        nx += (p.y - q.y)*(p.z + q.z); ny += (p.z - q.z)*(p.x + q.x); nz += (p.x - q.x)*(p.y + q.y)
      end
      l = Math.sqrt(nx**2 + ny**2 + nz**2)
      l < 1e-9 ? Geom::Vector3d.new(0,0,1) : Geom::Vector3d.new(nx/l, ny/l, nz/l)
    end
    def normal; @normal; end
    def reverse!; @pts.reverse!; @normal = Geom::Vector3d.new(-@normal.x, -@normal.y, -@normal.z); end
    def vertices; @pts.map {{ |p| Vertex.new(p) }}; end
    def valid?; @valid_flag; end
    def erase!; @valid_flag = false; @owner.delete(self); end
    def area
      s = 0.0
      @pts.each_with_index {{ |p, i| q = @pts[(i+1)%@pts.length]; s += p.x*q.y - q.x*p.y }}
      s.abs / 2.0
    end
    def pushpull(d)
      @extruded = d.abs
      @pts_top = @pts.map {{ |p| Geom::Point3d.new(p.x + @normal.x*d, p.y + @normal.y*d, p.z + @normal.z*d) }}
    end
    def all_pts; @pts + (@pts_top || []); end
    def vol; (@extruded || 0.0) * area; end
  end
  class Entities < Array
    def add_group; g = Group.new(self); self << g; g; end
    def add_face(pts)
      return nil if pts.length < 3
      f = Face.new(pts, self); self << f; f
    end
    def add_cpoint(p); self << p; p; end
  end
  class Group
    attr_accessor :name, :layer, :material, :entities, :entityID
    def initialize(parent=nil); @entities = Entities.new; @attrs = {{}}; @valid = true; @entityID = (NEXT_ID[0] += 1); @parent = parent; end
    def valid?; @valid; end
    def erase!; @valid = false; @parent.delete(self) if @parent; end
    def set_attribute(d, k, v); (@attrs[d] ||= {{}})[k] = v; end
    def get_attribute(d, k); (@attrs[d] || {{}})[k]; end
    def manifold?; true; end
    def volume; @entities.grep(Face).sum(&:vol); end
    def all_pts
      @entities.flat_map do |e|
        if e.is_a?(Group) then e.all_pts
        elsif e.is_a?(Face) then e.all_pts
        elsif e.is_a?(Geom::Point3d) then [e]
        else []
        end
      end
    end
    def bounds
      pts = all_pts
      return Geom::BoundingBox.new if pts.empty?
      Geom::BoundingBox.new(
        Geom::Point3d.new(pts.map(&:x).min, pts.map(&:y).min, pts.map(&:z).min),
        Geom::Point3d.new(pts.map(&:x).max, pts.map(&:y).max, pts.map(&:z).max)
      )
    end
  end
  class Camera; attr_accessor :perspective; def initialize(*_); end; end
  class View; attr_accessor :camera; def zoom_extents; end; def write_image(*_); end; end
  class Pages < Hash; attr_accessor :selected_page; def add(n); self[n]=n; end; def erase(n); delete(n); end; end
  class Model
    attr_reader :entities, :materials, :layers, :active_view, :pages
    def initialize; @entities=Entities.new; @materials=Materials.new; @layers=Layers.new; @active_view=View.new; @pages=Pages.new; end
    def start_operation(*_); end; def commit_operation; end; def abort_operation; end
  end
  @model = Model.new
  def self.active_model; @model; end
end
load '{rb_path}'
build_res = JSON.parse(DesignAgentPlanBuilder.build('{p_file.as_posix()}'))
meas_res = JSON.parse(DesignAgentPlanBuilder.measure)
root = Sketchup.active_model.entities.grep(Sketchup::Group).find {{ |g| g.name == 'DesignAgentPlan_Root' }}
win_grp = root.entities.grep(Sketchup::Group).find {{ |g| g.get_attribute('design_agent', 'kind') == 'window' }}
door_grp = root.entities.grep(Sketchup::Group).find {{ |g| g.get_attribute('design_agent', 'kind') == 'door' }}
rail_grp = root.entities.grep(Sketchup::Group).find {{ |g| g.get_attribute('design_agent', 'kind') == 'railing' }}
puts JSON.generate({{ build: build_res, measure: meas_res, win_parts: win_grp.entities.map(&:name), door_parts: door_grp.entities.map(&:name), rail_style: rail_grp.get_attribute('design_agent', 'style') }})
"""
            proc = subprocess.run(["ruby", "-e", stub], capture_output=True, text=True, encoding="utf-8", check=True)
            out = json.loads(proc.stdout.strip().splitlines()[-1])
            check("Ruby build 状态 ok", out["build"]["status"], "ok")
            check("飘窗生成台板与顶板", "飘窗台板" in out["win_parts"] and "飘窗顶板" in out["win_parts"], True)
            check("飘窗生成中梃与扇框", "中梃" in out["win_parts"] and "扇框" in out["win_parts"], True)
            check("双开门生成门套与左右双扇", "门套" in out["door_parts"] and "门扇左" in out["door_parts"] and "门扇右" in out["door_parts"], True)
            check("实心栏板属性正确", out["rail_style"], "solid")
            check("外挑飘窗不污染结构外包宽深", out["measure"]["bounds_mm"]["depth"], 5200, tol=5)
            check("full_bounds_mm 包含外挑飘窗深度", out["measure"]["full_bounds_mm"]["depth"] > 5700, True)
            _, v_issues = pv.compare(revised, out["measure"])
            check("plan_verify 精细门窗与挑空闭环 0 差异", v_issues, [])


def test_package_b():
    section("包 B：逐层独立层高 + 立面/剖面标高链与轴网配准（窗台/半层窗/女儿墙/腰线/分色）")
    import shutil
    import plan_building as pb
    import plan_core
    import plan_elevation as pe
    import plan_verify as pv

    # 1. 逐层层高解析与累积标高
    per_h, def_h = pb.parse_heights_spec("1=4500,2=3900,default=3600")
    check("逐层层高解析", (per_h, def_h), ({1: 4500.0, 2: 3900.0}, 3600.0))
    dummy_floors = [{"level": -1, "height": 3900}, {"level": 1, "height": 4500}, {"level": 2, "height": 3600}, {"level": 3, "height": 3600}]
    pb.compute_cumulative_elevations(dummy_floors)
    check("不等层高累积标高（含地下室）", {f["level"]: f["elevation"] for f in dummy_floors}, {-1: -3900.0, 1: 0.0, 2: 4500.0, 3: 8100.0})

    def line(a, b, layer="WALL"):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    def wall(x0, y0, x1, y1, t=200):
        h = t / 2
        if y0 == y1:
            return [line((x0 - h, y0 - h), (x1 + h, y0 - h)), line((x0 - h, y0 + h), (x1 + h, y0 + h))]
        return [line((x0 - h, y0 - h), (x0 - h, y1 + h)), line((x0 + h, y0 - h), (x0 + h, y1 + h))]

    # 构造一栋两层小楼（轴 1=0, 轴 2=8000；A=0, B=5000）：
    # 南墙 (y=0) 左半扇高窗 (x=1000..2200)，右半扇楼梯间窗 (x=5500..6700)
    base_walls = wall(0, 0, 8000, 0) + wall(0, 5000, 8000, 5000) + wall(0, 0, 0, 5000) + wall(8000, 0, 8000, 5000) + wall(4800, 0, 4800, 5000)
    axes_geom = [
        line((0, -1000), (0, 6000), "AXIS"),
        line((8000, -1000), (8000, 6000), "AXIS"),
        line((-1000, 0), (9000, 0), "AXIS"),
        line((-1000, 5000), (9000, 5000), "AXIS"),
    ]
    win_geom = [
        line((1000, -40), (2200, -40), "WINDOW"),
        line((1000, 40), (2200, 40), "WINDOW"),
        line((5500, -40), (6700, -40), "WINDOW"),
        line((5500, 40), (6700, 40), "WINDOW"),
    ]
    stair_geom = [line((5000, 1200 + i * 280), (6200, 1200 + i * 280), "STAIR") for i in range(9)]
    plan_texts = [
        {"text": "1", "anchor": (0, -1200), "point": (0, -1200), "height": 300, "layer": "AXIS"},
        {"text": "2", "anchor": (8000, -1200), "point": (8000, -1200), "height": 300, "layer": "AXIS"},
        {"text": "A", "anchor": (-1200, 0), "point": (-1200, 0), "height": 300, "layer": "AXIS"},
        {"text": "B", "anchor": (-1200, 5000), "point": (-1200, 5000), "height": 300, "layer": "AXIS"},
        {"text": "大堂", "anchor": (2400, 2500), "point": (2400, 2500), "height": 300, "layer": "T"},
        {"text": "楼梯间", "anchor": (6400, 4200), "point": (6400, 4200), "height": 300, "layer": "T"},
    ]
    f1_plan = plan_core.build_plan({"wall": base_walls, "window": win_geom, "stair": stair_geom, "axis": axes_geom}, plan_texts)
    f2_texts = [dict(t, text="办公" if t["text"] == "大堂" else t["text"]) for t in plan_texts]
    f2_plan = plan_core.build_plan({"wall": base_walls, "window": win_geom, "stair": stair_geom, "axis": axes_geom}, f2_texts)

    building = {
        "schema": "design-agent/building@1",
        "units": "mm",
        "storey": {"height": 2800},
        "bounds": f1_plan["bounds"],
        "floors": [
            {"level": 1, "name": "一层平面图", "frame": "f1", "kind": "floor", "height": 2800, "elevation": 0, "plan": f1_plan},
            {"level": 2, "name": "二层平面图", "frame": "f2", "kind": "floor", "height": 2800, "elevation": 2800, "plan": f2_plan},
        ],
        "assumptions": ["层高 2800 是统一值，不是从图上读的；不同层高时用 --storey 分别合并。"],
        "warnings": [],
    }

    # 2. 构造合成南立面图（原点偏移 x+10000, y_zero=20000）：
    # 标高链：-0.300, ±0.000, 4.500（首层高 4500！）, 8.100（二层高 3600！）, 9.600（女儿墙高 1500！）
    # 首层左窗高窗 z=1600..2800（双竖梃 3 格）；右侧楼梯半层窗跨在 4.500 楼板线上 z=3200..5400！
    # 首层顶腰线 z=4300..4500 + 外墙标注“首层干挂石材”
    ox_e, y0_e = 10000.0, 20000.0
    elev_texts = [
        {"text": "1-2 立面图", "anchor": (ox_e + 3500, y0_e - 2500), "point": (ox_e + 3500, y0_e - 2500), "height": 400, "layer": "PUB_TEXT"},
        {"text": "1", "anchor": (ox_e + 0, y0_e - 1200), "point": (ox_e + 0, y0_e - 1200), "height": 300, "layer": "AXIS_TEXT"},
        {"text": "2", "anchor": (ox_e + 8000, y0_e - 1200), "point": (ox_e + 8000, y0_e - 1200), "height": 300, "layer": "AXIS_TEXT"},
        {"text": "-0.300", "anchor": (ox_e - 2000, y0_e - 300 + 400), "point": (ox_e - 2000, y0_e + 100), "height": 250, "layer": "DIM_ELEV"},
        {"text": "±0.000", "anchor": (ox_e - 2000, y0_e + 400), "point": (ox_e - 2000, y0_e + 400), "height": 250, "layer": "DIM_ELEV"},
        {"text": "4.500", "anchor": (ox_e - 2000, y0_e + 4500 + 400), "point": (ox_e - 2000, y0_e + 4900), "height": 250, "layer": "DIM_ELEV"},
        {"text": "8.100", "anchor": (ox_e - 2000, y0_e + 8100 + 400), "point": (ox_e - 2000, y0_e + 8500), "height": 250, "layer": "DIM_ELEV"},
        {"text": "9.600", "anchor": (ox_e - 2000, y0_e + 9600 + 400), "point": (ox_e - 2000, y0_e + 10000), "height": 250, "layer": "DIM_ELEV"},
        {"text": "首层干挂石材", "anchor": (ox_e + 3000, y0_e + 2000), "point": (ox_e + 3000, y0_e + 2000), "height": 250, "layer": "PUB_TEXT"},
    ]
    elev_recs = [
        # 室外地平线 y = y0_e - 300（用来锁死几何零点 y0_e）
        line((ox_e - 1500, y0_e - 300), (ox_e + 9500, y0_e - 300), "E_GROUND"),
        # 首层左窗 (x=1000..2200, z=1600..2800)，内含两根竖梃（3 格）
        {"layer": "E_WINDOW", "type": "LWPOLYLINE", "points": [(ox_e + 1000, y0_e + 1600), (ox_e + 2200, y0_e + 1600), (ox_e + 2200, y0_e + 2800), (ox_e + 1000, y0_e + 2800)], "closed": True},
        line((ox_e + 1400, y0_e + 1600), (ox_e + 1400, y0_e + 2800), "E_WINDOW"),
        line((ox_e + 1800, y0_e + 1600), (ox_e + 1800, y0_e + 2800), "E_WINDOW"),
        # 右侧跨层半层窗 (x=5500..6700, z=3200..5400，跨在 4500 二层楼板线上！)
        {"layer": "E_WINDOW", "type": "LWPOLYLINE", "points": [(ox_e + 5500, y0_e + 3200), (ox_e + 6700, y0_e + 3200), (ox_e + 6700, y0_e + 5400), (ox_e + 5500, y0_e + 5400)], "closed": True},
        # 首层顶横向腰线 z=4300..4500
        line((ox_e, y0_e + 4300), (ox_e + 8000, y0_e + 4300), "分隔线"),
        line((ox_e, y0_e + 4500), (ox_e + 8000, y0_e + 4500), "分隔线"),
    ]
    view = pe.analyze_elevation_frame(elev_recs, elev_texts, title="1-2 立面图")
    view.update(source_file="南立面.dxf", source_frame="frame-3", source_frame_label="南立面图")
    pe.apply_elevations_to_building(building, [view])

    check("立面校准：首层层高 4500", building["floors"][0]["height"], 4500)
    check("立面校准：二层标高 4500、层高 3600", (building["floors"][1]["elevation"], building["floors"][1]["height"]), (4500, 3600))
    check("立面校准：首层墙高同步为 4500", building["floors"][0]["plan"]["walls"][0]["height"], 4500)
    check("立面校准：首层楼梯按 4500 重排踏步 (26 级)", building["floors"][0]["plan"]["stairs"][0]["risers"], 26)
    check("立面校准：屋面女儿墙高改为 1500", building["floors"][1]["plan"]["roof"]["parapets"][0]["height"], 1500)
    check("立面校准：室外地坪标高 -300", building["elevation_info"]["ground_elevation"], -300)
    check("立面校准：提取横向腰线 z=4300, h=200", building["elevation_info"]["cornices"], [{"z": 4300, "height": 200, "projection": 80}])
    check("立面校准：识别首层石材基座分色区", any(z["role"] == "base" and z["z1"] == 4500 for z in building["elevation_info"]["facade_zones"]), True)

    f1_opens = building["floors"][0]["plan"]["openings"]
    left_win = next(o for o in f1_opens if o["type"] == "window" and o["offset"] < 3000)
    span_win = next(o for o in f1_opens if o["type"] == "window" and o["offset"] > 3000)
    check("外窗窗台按立面校准为 1600、高 1200", (left_win["sill"], left_win["height"], left_win.get("mullions")), (1600, 1200, 3))
    check(
        "立面校准记录来源文件/图幅/图名",
        (left_win.get("elevation_source"), left_win.get("elevation_frame"), left_win.get("elevation_frame_label"), left_win.get("elevation_title")),
        ("南立面.dxf", "frame-3", "南立面图", "1-2 立面图"),
    )
    check("楼梯半层窗识别为跨层 lower (full_height=2200)", (span_win.get("spanning"), span_win["sill"], span_win["height"], span_win.get("full_height")), ("lower", 3200, 1300, 2200))
    check("跨层窗同样记录立面来源文件", span_win.get("elevation_source"), "南立面.dxf")
    check("二层对应墙底自动补切跨层上半洞口 (900mm)", any(o.get("spanning") == "upper" and o["height"] == 900 for o in building["floors"][1]["plan"]["openings"]), True)
    upper_span = next(o for o in building["floors"][1]["plan"]["openings"] if o.get("spanning") == "upper")
    check("跨层上半洞口记录立面来源图幅", upper_span.get("elevation_frame"), "frame-3")
    check("matched_views 记录来源文件与图幅", any(m.get("source_file") == "南立面.dxf" and m.get("source_frame") == "frame-3" for m in building["elevation_info"].get("matched_views", [])), True)

    # 2.1 文件级入口把来源文件/图幅写进立面视图，供后续洞口证据回查
    try:
        import ezdxf
    except ImportError:
        ezdxf = None
    if ezdxf is not None:
        with tempfile.TemporaryDirectory() as td:
            dxf_path = Path(td) / "南立面.dxf"
            dxf_doc = ezdxf.new("R2010")
            dxf_doc.units = ezdxf.units.MM
            msp = dxf_doc.modelspace()
            for rec in elev_recs:
                if rec["type"] == "LINE":
                    msp.add_line(rec["points"][0], rec["points"][1], dxfattribs={"layer": rec["layer"]})
                elif rec["type"] == "LWPOLYLINE":
                    msp.add_lwpolyline(rec["points"], close=rec.get("closed", False), dxfattribs={"layer": rec["layer"]})
            for txt in elev_texts:
                msp.add_text(txt["text"], dxfattribs={"layer": txt["layer"], "height": txt["height"]}).set_placement(txt["anchor"])
            dxf_doc.saveas(str(dxf_path))
            collected_views = pe.collect_elevation_views_from_file(dxf_path)
            check("collect_elevation_views_from_file 解析出立面视图", len(collected_views) >= 1, True)
            collected_view = collected_views[0]
            check("立面视图记录来源文件", Path(collected_view.get("source_file", "")).name, "南立面.dxf")
            check("立面视图记录图幅 id", collected_view.get("source_frame"), "full")

    # 3. Ruby 桩件验证立面勒脚、腰线、基座分色饰面与跨层半层窗，且不破坏 plan_verify 体积闭环
    if shutil.which("ruby"):
        rb_path = (ROOT / "resources" / "skills" / "sketchup" / "scripts" / "plan_builder.rb").as_posix()
        with tempfile.TemporaryDirectory() as td:
            b_file = Path(td) / "pkg_b.building.json"
            b_file.write_text(json.dumps(building, ensure_ascii=False), encoding="utf-8")
            # 复用最小 SketchUp API 桩件
            stub_src = Path(__file__).read_text(encoding="utf-8")
            stub_body = stub_src.split('stub = f"""', 1)[1].split("load '{rb_path}'", 1)[0]
            runner = (
                stub_body.replace("{{", "{").replace("}}", "}")
                + f"""
load '{rb_path}'
build_res = JSON.parse(DesignAgentPlanBuilder.build('{b_file.as_posix()}'))
meas_res = JSON.parse(DesignAgentPlanBuilder.measure)
root = Sketchup.active_model.entities.grep(Sketchup::Group).find {{ |g| g.name == 'DesignAgentPlan_Root' }}
facade_kinds = root.entities.grep(Sketchup::Group).select {{ |g| g.get_attribute('design_agent', 'kind') == 'facade' }}.map {{ |g| g.get_attribute('design_agent', 'subkind') }}
puts JSON.generate({{ build: build_res, measure: meas_res, facade_kinds: facade_kinds }})
"""
            )
            proc = subprocess.run(["ruby", "-e", runner], capture_output=True, text=True, encoding="utf-8", check=True)
            out = json.loads(proc.stdout.strip().splitlines()[-1])
            check("包 B Ruby build 状态 ok", out["build"]["status"], "ok")
            check("生成勒脚 + 腰线 + 基座分色三类外立面构造", sorted(out["facade_kinds"]), ["cladding", "cornice", "plinth"])
            _, b_issues = pv.compare(building, out["measure"])
            check("包 B 多层不等层高 + 跨层窗 + 外立面饰面 plan_verify 0 差异", b_issues, [])


def test_package_c():
    section("包 C：首层室外场地与平面外附构件（室内零污染 / 局部高差勒脚 / 直跑与三面台阶 / L形无障碍坡道 / 雨篷 / 壁柱）")
    import shutil
    import plan_building as pb
    import plan_core
    import plan_revise as prv
    import plan_site as ps
    import plan_verify as pv

    def line(a, b, layer="WALL"):
        return {"layer": layer, "type": "LINE", "points": [a, b], "closed": False}

    def wall(x0, y0, x1, y1, t=200):
        h = t / 2
        if y0 == y1:
            return [line((x0 - h, y0 - h), (x1 + h, y0 - h)), line((x0 - h, y0 + h), (x1 + h, y0 + h))]
        return [line((x0 - h, y0 - h), (x0 - h, y1 + h)), line((x0 + h, y0 - h), (x0 + h, y1 + h))]

    # 1. 纯室内户型：没有室外图元、没有负标高 → site 必须不存在（绝不污染家装平面）
    indoor_walls = wall(0, 0, 6000, 0) + wall(0, 4000, 6000, 4000) + wall(0, 0, 0, 4000) + wall(6000, 0, 6000, 4000)
    indoor_plan = plan_core.build_plan({"wall": indoor_walls}, [{"text": "客厅", "anchor": (3000, 2000), "point": (3000, 2000), "height": 300, "layer": "T"}])
    check("纯室内平面不生成 site 字段", "site" in indoor_plan, False)

    # 2. 单体首层平面（10000×6000）：
    # - 南侧主入口标高 -0.450：带 1200 深缓冲平台 + 3 级直跑台阶 + 两侧 240 宽垂带矮墙 + 3600×1600 雨篷 (KX) + 两根外附装饰壁柱 (立面墙线)
    # - 西侧次入口标高 -0.300（坡地不同高差！）：STAIR 图层上的回字形三面踏步（不再报「两侧没墙」警告！）
    # - 东侧无障碍坡道（L 形折返，从 z=-450 到 -20）
    b_walls = wall(0, 0, 10000, 0) + wall(0, 6000, 10000, 6000) + wall(0, 0, 0, 6000) + wall(10000, 0, 10000, 6000)
    ground_recs = [
        # 南门直跑台阶（x=3200..6800，外皮 y=-100，缓冲平台到 y=-1300，3 道踏步 y=-1300/-1600/-1900）+ 左右 240 垂带
        line((3200, -1300), (6800, -1300), "GROUND"),
        line((3200, -1600), (6800, -1600), "GROUND"),
        line((3200, -1900), (6800, -1900), "GROUND"),
        line((2960, -2100), (2960, -100), "GROUND"),
        line((3200, -2100), (3200, -100), "GROUND"),
        line((2960, -2100), (3200, -2100), "GROUND"),
        line((6800, -2100), (6800, -100), "GROUND"),
        line((7040, -2100), (7040, -100), "GROUND"),
        line((6800, -2100), (7040, -2100), "GROUND"),
        # 环绕北侧和东侧的 800 宽散水线
        line((-900, 6900), (10900, 6900), "GROUND"),
        line((10900, -900), (10900, 6900), "GROUND"),
    ]
    # 西门回字形三面踏步（画在 STAIR 图层上，位于 x=-100 外侧：x=-400, -700 两圈 U 形）
    west_wrap_stair = [
        line((-400, 2200), (-100, 2200), "STAIR"),
        line((-400, 2200), (-400, 3800), "STAIR"),
        line((-400, 3800), (-100, 3800), "STAIR"),
        line((-700, 1900), (-100, 1900), "STAIR"),
        line((-700, 1900), (-700, 4100), "STAIR"),
        line((-700, 4100), (-100, 4100), "STAIR"),
    ]
    canopy_recs = [
        {"layer": "KX", "type": "LWPOLYLINE", "points": [(3000, -1700), (7000, -1700), (7000, -100), (3000, -100)], "closed": True}
    ]
    trim_recs = [
        # 装饰壁柱 (400×250) 与竖向遮阳翼墙 (100×500)
        {"layer": "立面墙线", "type": "LWPOLYLINE", "points": [(1800, -350), (2200, -350), (2200, -100), (1800, -100)], "closed": True},
        {"layer": "立面墙线", "type": "LWPOLYLINE", "points": [(8200, -600), (8300, -600), (8300, -100), (8200, -100)], "closed": True},
    ]
    site_texts = [
        {"text": "门厅", "anchor": (5000, 3000), "point": (5000, 3000), "height": 300, "layer": "T"},
        {"text": "-0.450", "anchor": (5000, -2600), "point": (5000, -2600), "height": 250, "layer": "DIM_ELEV"},
        {"text": "-0.300", "anchor": (-1500, 3000), "point": (-1500, 3000), "height": 250, "layer": "DIM_ELEV"},
    ]
    site_plan = plan_core.build_plan(
        {"wall": b_walls, "stair": west_wrap_stair, "ground": ground_recs, "canopy": canopy_recs, "trim": trim_recs},
        site_texts,
        options={"storey_height": 3900},
    )
    check("室外 STAIR 台阶不再误报「两侧没找到墙」", [w for w in site_plan["warnings"] if "两侧没找到墙" in w], [])
    site = site_plan.get("site") or {}
    check("识别出 2 处室外台阶（南直跑 + 西三面回字）", sorted(s["kind"] for s in site.get("steps", [])), ["straight", "wrap3"])
    south_step = next(s for s in site["steps"] if s["kind"] == "straight")
    west_step = next(s for s in site["steps"] if s["kind"] == "wrap3")
    check("南门台阶按就近标高落到 -450 且带双侧垂带", (south_step["z_bottom"], len(south_step.get("cheeks", []))), (-450, 2))
    check("西门三面台阶按就近标高落到 -300（非写死 -450）", west_step["z_bottom"], -300)
    check("识别出散水 apron=800", site.get("apron", {}).get("width"), 800, tol=30)
    check("识别出入口雨篷 CP1", len(site.get("canopies", [])), 1)
    check("识别出壁柱 pilaster 与遮阳翼墙 fin", sorted(t["kind"] for t in site.get("trims", [])), ["fin", "pilaster"])

    # 3. 人工审核框添加一条 L 形折返无障碍坡道 → plan_revise 自动重算两段楔形斜坡 + 转角水平休息平台 + 两侧扶手
    edited = json.loads(json.dumps(site_plan))
    edited["site"]["ramps"] = [
        {"id": "new-RP-1", "points": [[12500, -1500], [12500, 2500], [10200, 2500]], "width": 1500, "z_start": -450, "z_end": -20, "manual": True}
    ]
    revised_site_plan, _ = prv.revise(site_plan, edited)
    ramp = revised_site_plan["site"]["ramps"][0]
    check("L 形无障碍坡道生成 2 段斜坡 + 1 块转角水平平台", (len(ramp["segments"]), len(ramp.get("landings", []))), (2, 1))
    check("L 形坡道生成 4 条两侧护栏路径", len(ramp.get("railings", [])), 4)

    # 平移同步测试
    moved = json.loads(json.dumps(revised_site_plan))
    pb.translate_plan(moved, 500, -300)
    check("多层平移时室外雨篷与坡道同步移动", moved["site"]["canopies"][0]["polygon"][0], [revised_site_plan["site"]["canopies"][0]["polygon"][0][0] + 500, revised_site_plan["site"]["canopies"][0]["polygon"][0][1] - 300])

    # 4. Ruby 桩件端到端验证：建出场地勒脚、散水、台阶+垂带、L形楔形坡道+挡坎+扶手、雨篷、壁柱、翼墙，且 plan_verify 0 差异
    if shutil.which("ruby"):
        rb_path = (ROOT / "resources" / "skills" / "sketchup" / "scripts" / "plan_builder.rb").as_posix()
        with tempfile.TemporaryDirectory() as td:
            s_file = Path(td) / "pkg_c.plan.json"
            s_file.write_text(json.dumps(revised_site_plan, ensure_ascii=False), encoding="utf-8")
            stub_src = Path(__file__).read_text(encoding="utf-8")
            stub_body = stub_src.split('stub = f"""', 1)[1].split("load '{rb_path}'", 1)[0]
            runner = (
                stub_body.replace("{{", "{").replace("}}", "}")
                + f"""
load '{rb_path}'
build_res = JSON.parse(DesignAgentPlanBuilder.build('{s_file.as_posix()}'))
meas_res = JSON.parse(DesignAgentPlanBuilder.measure)
root = Sketchup.active_model.entities.grep(Sketchup::Group).find {{ |g| g.name == 'DesignAgentPlan_Root' }}
site_subkinds = root.entities.grep(Sketchup::Group).select {{ |g| %w[site facade].include?(g.get_attribute('design_agent', 'kind')) }}.map {{ |g| g.get_attribute('design_agent', 'subkind') }}
puts JSON.generate({{ build: build_res, measure: meas_res, subkinds: site_subkinds }})
"""
            )
            proc = subprocess.run(["ruby", "-e", runner], capture_output=True, text=True, encoding="utf-8", check=True)
            out = json.loads(proc.stdout.strip().splitlines()[-1])
            check("包 C Ruby build 状态 ok", out["build"]["status"], "ok")
            for sk in ("plinth", "apron", "step", "ramp", "canopy", "pilaster", "fin"):
                check(f"Ruby 成功生成 {sk} 三维构件组", sk in out["subkinds"], True)
            _, c_issues = pv.compare(revised_site_plan, out["measure"])
            check("包 C 室外台阶坡道雨篷壁柱不干扰室内墙体房间核对（0 差异）", c_issues, [])


def test_revise_site_and_storey():
    section("审核合入：室外场地与层高的改动要进修订记录，临时 id 换成正式编号")
    import plan_revise as pvr

    base = {
        "schema": "design-agent/plan@1",
        "storey": {"height": 2800},
        "walls": [],
        "openings": [],
        "rooms": [],
        "site": {
            "steps": [{"id": "ST1", "box": [[0, 0], [1500, 0], [1500, 1200], [0, 1200]], "count": 3, "z_top": -20, "z_bottom": -450}],
            "ramps": [],
        },
    }
    edited = json.loads(json.dumps(base))
    edited["storey"]["height"] = 3000
    edited["site"]["steps"][0]["count"] = 4
    edited["site"]["steps"][0]["z_bottom"] = -600
    edited["site"]["ramps"].append({"id": "new-site-abc", "points": [[0, 0], [0, 3000]], "width": 1500, "z_start": -600, "z_end": -20})

    revs = pvr.diff_plans(base, edited)
    check("层高改动进修订记录", any(x["kind"] == "storey" and x["action"] == "changed" for x in revs), True)
    check("台阶改动进修订记录", any(x["kind"] == "site_step" and x["action"] == "changed" for x in revs), True)
    check("新坡道进修订记录", any(x["kind"] == "site_ramp" and x["action"] == "added" for x in revs), True)
    step_detail = next((x["detail"] for x in revs if x["kind"] == "site_step"), "")
    check("台阶修订写明级数和底标高", all(k in step_detail for k in ("级数", "底标高")), True)
    check("没改的场地构件不进记录", [x for x in pvr.diff_plans(base, base) if x["kind"].startswith("site_")], [])

    pvr.normalize_ids(edited)
    check("临时坡道 id 换成 RP1", edited["site"]["ramps"][0]["id"], "RP1")
    check("换 id 后打上 manual", edited["site"]["ramps"][0].get("manual"), True)
    check("已有正式编号的台阶不动", edited["site"]["steps"][0]["id"], "ST1")


def test_calibration_workbench():
    print("\n图纸校准台：体检分幅 + 单层轻量悬停矢量 + 平立剖冲突诊断与一键裁决")
    try:
        import ezdxf
    except ImportError:
        print("  ⚠️ 没有 ezdxf，跳过")
        return

    cal_script = ROOT / "resources" / "skills" / "cad" / "scripts" / "plan_calibrate.py"
    ext_script = ROOT / "resources" / "skills" / "cad" / "scripts" / "plan_extract.py"
    prep_script = ROOT / "resources" / "skills" / "cad" / "scripts" / "plan_review_prep.py"

    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        dxf_path = td_p / "cal_sample.dxf"
        doc = ezdxf.new("R2010")
        doc.header["$INSUNITS"] = 4
        msp = doc.modelspace()

        # Frame 1：一层平面图（使用缩写图层 QT 测试未自动命中墙层提示 + 悬停高亮矢量）
        msp.add_lwpolyline([(0, 0), (12000, 0), (12000, 9000), (0, 9000)], close=True, dxfattribs={"layer": "FRAME"})
        msp.add_text("一层平面图", dxfattribs={"layer": "TITLE", "height": 500}).set_placement((4500, 500))
        msp.add_text("图号：建施-01 比例 1:100 日期 2026-12-17", dxfattribs={"layer": "TITLE", "height": 200}).set_placement((500, 800))
        # 外墙双线（x=2000..8000, y=2000..6000, 墙厚 200，画在 QT 层）
        for pts in (
            [(1900, 1900), (8100, 1900)], [(2100, 2100), (7900, 2100)],
            [(1900, 6100), (8100, 6100)], [(2100, 5900), (7900, 5900)],
            [(1900, 1900), (1900, 6100)], [(2100, 2100), (2100, 5900)],
            [(8100, 1900), (8100, 6100)], [(7900, 2100), (7900, 5900)],
        ):
            msp.add_line(pts[0], pts[1], dxfattribs={"layer": "QT"})
        msp.add_text("门厅", dxfattribs={"layer": "TEXT", "height": 300}).set_placement((5000, 4000))

        # Frame 2：南立面图（右移 16000）
        msp.add_lwpolyline([(16000, 0), (28000, 0), (28000, 9000), (16000, 9000)], close=True, dxfattribs={"layer": "FRAME"})
        msp.add_text("南立面图", dxfattribs={"layer": "TITLE", "height": 500}).set_placement((20500, 500))
        msp.add_line((18000, 2000), (26000, 2000), dxfattribs={"layer": "E_WALL"})
        doc.saveas(str(dxf_path))

        # 1. inspect：体检 + 分幅 + 缩略图
        r_ins = subprocess.run(
            [sys.executable, str(cal_script), "inspect", str(dxf_path), "--thumbs-dir", str(td_p / "thumbs")],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("校准台 inspect 退出码 0", r_ins.returncode, 0)
        ins = json.loads(r_ins.stdout)
        check("inspect 分出 2 个图幅", len(ins["frames"]), 2)
        check("图幅角色自动识别为 plan + elevation", [f["kind"] for f in ins["frames"]], ["plan", "elevation"])
        check(
            "inspect 输出图框元数据",
            (
                ins["frames"][0].get("floor_label"),
                ins["frames"][0].get("drawing_no"),
                ins["frames"][0].get("scale"),
                ins["frames"][0].get("date"),
            ),
            ("1F", "建施-01", "1:100", "2026-12-17"),
        )
        check("图幅缩略图文件已生成", all(f["thumb"] and Path(f["thumb"]).exists() for f in ins["frames"]), True)
        check("未命中常规 WALL 层时体检给出映射提示", any(c["code"] == "no_auto_wall" for c in ins["checks"]), True)

        # 2. layer-preview：只截取 frame-1 范围 + 导出 QT 悬停高亮线段
        r_lp = subprocess.run(
            [sys.executable, str(cal_script), "layer-preview", str(dxf_path), "--frame", "frame-1", "--out-dir", str(td_p / "previews")],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("layer-preview 退出码 0", r_lp.returncode, 0)
        lp = json.loads(r_lp.stdout)
        check("layer-preview 底图 PNG 存在", Path(lp["image"]).exists(), True)
        check("layer-preview 范围精准落在 frame-1（非整张 28m 大图）", lp["extent"][2], 12000.0, tol=50)
        check("layer-preview 导出 QT 图层悬停矢量线段", len(lp["layer_vectors"].get("QT", [])) >= 8, True)
        check("layer-preview 附带原始总段数 layer_vector_totals", lp.get("layer_vector_totals", {}).get("QT", 0) >= 8, True)

        r_lv = subprocess.run(
            [sys.executable, str(cal_script), "layer-vectors", str(dxf_path), "--frame", "frame-1", "--layer", "QT"],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("按需拉取单层全量 layer-vectors 退出码 0", r_lv.returncode, 0)
        lv_json = json.loads(r_lv.stdout)
        check("layer-vectors 返回完整 QT 线段", lv_json["total"] == len(lv_json["segments"]) and lv_json["total"] >= 8, True)

        # 3. 按 QT 提取后 plan_review_prep 同样带 layer_vectors
        f1_plan = td_p / "f1.plan.json"
        r_ext = subprocess.run(
            [sys.executable, str(ext_script), str(dxf_path), "--frame", "frame-1", "--wall-layer", "QT", "--out", str(f1_plan)],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("映射 QT 提取成功", r_ext.returncode, 0)
        r_prep = subprocess.run(
            [sys.executable, str(prep_script), "--plan", str(f1_plan), "--out-dir", str(td_p / "review")],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("plan_review_prep 退出码 0", r_prep.returncode, 0)
        prep_json = json.loads((td_p / "review" / "f1.review.json").read_text(encoding="utf-8"))
        check("review.json 顺带产出 QT 悬停高亮矢量", len(prep_json.get("layer_vectors", {}).get("QT", [])) >= 8, True)

        # 4. diagnose-building + apply-decisions（层高、轴网平移、女儿墙、室外标高、窗台裁决同步）
        f1_data = json.loads(f1_plan.read_text(encoding="utf-8"))
        f1_data["openings"] = [
            {"id": "W1", "type": "window", "wall": f1_data["walls"][0]["id"], "offset": 1000, "width": 1500, "height": 1500, "sill": 1500, "sill_source": "elevation"}
        ]
        f1_plan.write_text(json.dumps(f1_data, ensure_ascii=False), encoding="utf-8")
        f2_data = json.loads(json.dumps(f1_data))
        f2_data["roof"] = {"outline": [[0, 0], [6000, 0], [6000, 4000], [0, 4000]], "thickness": 120, "parapets": [{"start": [0, 0], "end": [6000, 0], "thickness": 200, "height": 1500}]}
        b_path = td_p / "cal.building.json"
        b_doc = {
            "schema": "design-agent/building@1",
            "units": "mm",
            "elevation_calibration": {"parapet_height": 1500},
            "facade": {"plinth": {"ground_elevation": -450}, "cornices": [{"z": 3600}]},
            "floors": [
                {"level": 1, "name": "首层", "height": 3600, "elevation": 0, "plan_path": str(f1_plan), "plan": f1_data, "alignment": {"method": "axis", "shift": [0, 0]}},
                {"level": 2, "name": "二层", "height": 3000, "elevation": 3600, "plan": f2_data, "alignment": {"method": "bbox", "shift": [0, 0]}},
            ],
            "warnings": [],
        }
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")

        r_diag = subprocess.run([sys.executable, str(cal_script), "diagnose-building", "--building", str(b_path)], capture_output=True, text=True, encoding="utf-8")
        check("diagnose-building 退出码 0", r_diag.returncode, 0)
        diag = json.loads(r_diag.stdout)
        check("diagnose 输出 2 层墙线供 2D 叠图", [len(f["wall_segments"]) > 0 for f in diag["floors"]], [True, True])
        check("diagnose 识别窗台与女儿墙校准项", {c["category"] for c in diag["conflicts"]} >= {"window_sill", "parapet"}, True)
        check("diagnose 报告携带逐层构件证据", sorted(c["component_id"] for c in diag.get("evidence", {}).get("components", [])), ["1/W1", "2/W1"])
        check("diagnose 构件证据含定位与窗台来源", diag["evidence"]["components"][0]["location"]["wall"], f1_data["walls"][0]["id"])

        dec_path = td_p / "decisions.json"
        dec_path.write_text(json.dumps({
            "floor_heights": {"1": 4200},
            "floor_offsets": {"2": [150, -80]},
            "parapet_height": 1100,
            "ground_elevation": -300,
            "opening_overrides": [{"level": 1, "only_calibrated": True, "sill": 900}],
        }), encoding="utf-8")
        r_app = subprocess.run(
            [sys.executable, str(cal_script), "apply-decisions", "--building", str(b_path), "--decisions", str(dec_path)],
            capture_output=True, text=True, encoding="utf-8",
        )
        check("apply-decisions 退出码 0", r_app.returncode, 0)
        diag2 = json.loads(r_app.stdout)
        check("首层改 4200 后二层累积标高自动变为 4200", diag2["floors"][1]["elevation"], 4200.0)
        check("二层手动平移偏移记录为 [150, -80]", diag2["floors"][1]["align_offset"], [150.0, -80.0])
        check("女儿墙裁决为 1100、室外标高更新为 -300", (diag2["facade"]["parapet_height"], diag2["facade"]["ground_elevation"]), (1100.0, -300.0))
        synced_f1 = json.loads(f1_plan.read_text(encoding="utf-8"))
        check("单层 plan.json 同步采纳平面窗台 900 与新层高 4200", (synced_f1["openings"][0]["sill"], synced_f1["storey"]["height"]), (900.0, 4200.0))


def test_calibration_dxf_export():
    section("校准台：导出标准分层 DXF（1F-WALL / 1F-DOOR …，可被 plan_extract 认回来）")
    try:
        import ezdxf
    except ImportError:
        print("  ⚠️ 没有 ezdxf，跳过")
        return

    cal_script = ROOT / "resources" / "skills" / "cad" / "scripts" / "plan_calibrate.py"
    plan = {
        "schema": "design-agent/plan@1",
        "storey": {"height": 3000},
        "walls": [
            {"id": "W1", "start": [0, 0], "end": [8000, 0], "thickness": 200},
            {"id": "W2", "start": [8000, 0], "end": [8000, 6000], "thickness": 200},
        ],
        "openings": [
            {"id": "D1", "type": "door", "wall": "W1", "offset": 1000, "width": 900, "height": 2100, "sill": 0},
            {"id": "C1", "type": "window", "wall": "W2", "offset": 1000, "width": 1500, "height": 1500, "sill": 900},
        ],
        "rooms": [{"id": "R1", "name": "客厅", "polygon": [[0, 0], [8000, 0], [8000, 6000], [0, 6000]], "seed": [4000, 3000], "area_m2": 48}],
        "axes": {"lines": [{"label": "1", "point": [0, 0], "dir": [0, 1]}]},
        "roofs": [{"outline": [[0, 0], [8000, 0], [8000, 6000], [0, 6000]], "ridge": [[0, 3000], [8000, 3000]]}],
        "site": {"steps": [{"id": "ST1", "box": [[3000, -1500], [5000, -1500], [5000, -500], [3000, -500]]}]},
    }

    def export(building_path, out_path, extra=None):
        return subprocess.run(
            [sys.executable, str(cal_script), "export-dxf", "--building", str(building_path), "--out", str(out_path), *(extra or [])],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )

    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        p_path = td_p / "demo.plan.json"
        p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        out = td_p / "demo.dxf"
        proc = export(p_path, out)
        check("单层导出退出码 0", proc.returncode, 0)
        check("DXF 已生成", out.exists(), True)

        doc = ezdxf.readfile(str(out))
        names = {layer.dxf.name for layer in doc.layers}
        for name in ("1F-WALL", "1F-DOOR", "1F-WINDOW", "1F-ROOM", "1F-AXIS", "1F-ROOF", "1F-SITE"):
            check("图层 %s" % name, name in names, True)
        msp = doc.modelspace()
        walls = [e for e in msp if e.dxf.layer == "1F-WALL"]
        check("墙 2 段", len(walls), 2)
        check("墙是闭合多段线", walls[0].closed, True)
        ys = [pt[1] for pt in walls[0].get_points("xy")]
        check("墙按外皮画（厚度 200）", round(max(ys) - min(ys), 1), 200.0)
        check("窗画成双线", len([e for e in msp if e.dxf.layer == "1F-WINDOW"]), 2)
        check("门画成单线", len([e for e in msp if e.dxf.layer == "1F-DOOR"]), 1)
        check("房间名写成文字", len([e for e in msp if e.dxf.layer == "1F-ROOM" and e.dxftype() == "TEXT"]), 1)

        # 多层：每层一套图层；--levels 只导指定层
        b_path = td_p / "demo.building.json"
        b_path.write_text(
            json.dumps(
                {
                    "schema": "design-agent/building@1",
                    "floors": [
                        {"level": 1, "name": "一层", "plan": plan},
                        {"level": 2, "name": "二层", "plan": plan},
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        out_b = td_p / "demo.building.dxf"
        proc_b = export(b_path, out_b)
        check("多层导出退出码 0", proc_b.returncode, 0)
        names_b = {layer.dxf.name for layer in ezdxf.readfile(str(out_b)).layers}
        check("一层图层", "1F-WALL" in names_b, True)
        check("二层图层", "2F-WALL" in names_b, True)

        out_lv = td_p / "demo.level2.dxf"
        proc_lv = export(b_path, out_lv, ["--levels", "2"])
        check("按层号筛选退出码 0", proc_lv.returncode, 0)
        names_lv = {layer.dxf.name for layer in ezdxf.readfile(str(out_lv)).layers}
        check("只导出二层", ("2F-WALL" in names_lv, "1F-WALL" in names_lv), (True, False))


def test_codecheck_clear_height():
    section("规范初查：没给吊顶后净高时，净高不能判满足")
    plan = bedroom_plan()
    plan["storey"]["height"] = 3000
    plan["openings"][0]["width"] = 1000
    items = {f["item"]: f["status"] for f in pc.check(plan, rules())}
    check("未给净高：按层高计但不判满足", items.get("卧室 / 起居室净高"), "warn")
    items = {f["item"]: f["status"] for f in pc.check(plan, rules(), ceiling_height=2600)}
    check("给净高 2600：判满足", items.get("卧室 / 起居室净高"), "pass")
    items = {f["item"]: f["status"] for f in pc.check(plan, rules(), ceiling_height=2400)}
    check("净高 2400 低于 2600：判不满足", items.get("卧室 / 起居室净高"), "fail")

    missing_sill = bedroom_plan()
    missing_sill["openings"][1].pop("sill")
    findings = pc.check(missing_sill, rules())
    check(
        "缺窗台高度不中断初查，只提示核对",
        any(f["item"] == "外窗防护" and f["status"] == "warn" and "未提供窗台高度" in f["detail"] for f in findings),
        True,
    )


def test_codecheck_low_confidence_area():
    section("规范初查：房间轮廓置信度低时，面积够也不判满足")
    plan = bedroom_plan()
    plan["storey"]["height"] = 3000
    plan["openings"][0]["width"] = 1000
    plan["rooms"][0]["confidence"] = "low"
    plan["rooms"][0]["area_m2"] = 8.0
    finding = next(f for f in pc.check(plan, rules()) if f["item"] == "卧室面积")
    check("低置信度、面积够：不判满足", finding["status"], "warn")
    check("低置信度：说明里提示核对轮廓", "置信度低" in finding["detail"], True)

    plan["rooms"][0]["area_m2"] = 3.0
    finding = next(f for f in pc.check(plan, rules()) if f["item"] == "卧室面积")
    check("低置信度、面积不够：只提示核对，不判不满足", finding["status"], "warn")

    plan["rooms"][0]["confidence"] = "high"
    plan["rooms"][0]["area_m2"] = 8.0
    finding = next(f for f in pc.check(plan, rules()) if f["item"] == "卧室面积")
    check("高置信度、面积够：判满足", finding["status"], "pass")


def test_codecheck_targets_and_clause_ref():
    section("规范初查：问题带关联构件与条文号，JSON 带平面 / 标注图路径")
    findings = pc.check(bedroom_plan(), rules())
    by_item = {f["item"]: f for f in findings}
    check("面积问题关联房间", by_item["卧室面积"]["target"], {"kind": "room", "id": "R1"})
    check("门宽问题关联洞口", by_item["门洞宽度"]["target"], {"kind": "opening", "id": "D1"})
    check("采光问题关联房间", by_item["直接采光"]["target"], {"kind": "room", "id": "R1"})
    check("层高问题不关联构件", by_item["层高"]["target"], None)
    check("条文号拆出标准与条号", by_item["层高"]["clause_ref"], {"standard": "GB 55038-2025", "article": "4.1.2"})
    check("非「标准 + 第 x 条」格式返回 None", pc.clause_ref("说明性文字"), None)

    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "one.plan.json")
        Path(path).write_text(json.dumps(bedroom_plan(), ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_codecheck.py"), "--plan", path],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("初查退出码 1（层高不满足）", proc.returncode, 1)
        data = json.loads(Path(tmp, "one.codecheck.json").read_text(encoding="utf-8"))
        check("JSON 记录平面路径", data.get("plan"), str(Path(path).resolve()))
        check("JSON 记录标注图路径", bool(data.get("image")) and data["image"].replace("\\", "/").endswith("one.codecheck.png"), True)


def audit_plan():
    """8000×4000 一层：门洞重叠、洞口超墙长、柱压洞口、墙端头断开、窄走道、楼梯踏步、坡道过陡。"""
    return {
        "schema": "design-agent/plan@1",
        "bounds": {"width": 8000, "depth": 4000},
        "storey": {"height": 3000},
        "walls": [
            {"id": "W1", "start": [0, 0], "end": [8000, 0], "thickness": 200, "height": 3000},
            {"id": "W2", "start": [8000, 0], "end": [8000, 4000], "thickness": 200, "height": 3000},
            {"id": "W3", "start": [8000, 4000], "end": [0, 4000], "thickness": 200, "height": 3000},
            {"id": "W4", "start": [0, 4000], "end": [0, 0], "thickness": 200, "height": 3000},
            {"id": "W5", "start": [4000, 1000], "end": [4000, 3000], "thickness": 200, "height": 3000},
            {"id": "W6", "start": [4300, 3000], "end": [5000, 3000], "thickness": 200, "height": 3000},
        ],
        "openings": [
            {"id": "D1", "type": "door", "wall": "W1", "offset": 1000, "width": 900, "height": 2100, "sill": 0},
            {"id": "D2", "type": "door", "wall": "W1", "offset": 1500, "width": 900, "height": 2100, "sill": 0},
            {"id": "C1", "type": "window", "wall": "W3", "offset": 7000, "width": 1500, "height": 1500, "sill": 900},
        ],
        "columns": [{"id": "K1", "center": [1500, 0], "width": 600, "depth": 600, "height": 3000}],
        "rooms": [
            {"id": "R1", "name": "走廊", "area_m2": 3.0, "polygon": [[100, 100], [1100, 100], [1100, 3900], [100, 3900]]},
        ],
        "stairs": [
            {
                "id": "S1",
                "box": [[6000, 500], [7800, 500], [7800, 3500], [6000, 3500]],
                "hole": [[6000, 500], [7800, 500], [7800, 3500], [6000, 3500]],
                "risers": 16,
                "riser_height": 180,
                "tread": 250,
            }
        ],
        "site": {"ramps": [{"id": "RP1", "segments": [{"start": [0, -1000], "end": [1200, -1000], "width": 1500, "z0": -450, "z1": -20}]}]},
    }


def test_plan_audit():
    section("综合审查：几何矛盾 / 走道 / 楼梯 / 坡道 / 多层联合")
    import plan_audit as pa

    with open(SCRIPTS / "plan_audit_rules.json", encoding="utf-8") as f:
        rules = json.load(f)
    findings = pa.check_plan(audit_plan(), rules)
    by_item = {}
    for item in findings:
        by_item.setdefault(item["item"], []).append(item)

    check("门窗重叠判不满足", [f["status"] for f in by_item.get("门窗重叠", [])], ["fail"])
    check("重叠说明写出重叠量", "400mm" in by_item["门窗重叠"][0]["detail"], True)
    check("洞口超出墙长判不满足", [f["status"] for f in by_item.get("洞口超出墙长", [])], ["fail"])
    check("柱压两个洞口各报一次", len(by_item.get("柱压门窗洞口", [])), 2)
    check("柱压洞口判不满足", by_item["柱压门窗洞口"][0]["status"], "fail")
    check("墙端头断开判需注意", [f["status"] for f in by_item.get("墙体断开", [])], ["warn"])
    check("窄走道判需注意", [f["status"] for f in by_item.get("走道净宽", [])], ["warn"])
    check("走道净宽写出实测值", "1000mm" in by_item["走道净宽"][0]["detail"], True)
    check("踏步高度超限", [f["status"] for f in by_item.get("楼梯踏步高度", [])], ["warn"])
    check("踏步宽度不足", [f["status"] for f in by_item.get("楼梯踏步宽度", [])], ["warn"])
    check("坡道过陡", [f["status"] for f in by_item.get("无障碍坡道坡度", [])], ["warn"])
    check("尺寸类不冒充规范条文", by_item["走道净宽"][0]["clause"], "")
    check("问题带关联构件", by_item["门窗重叠"][0]["target"], {"kind": "opening", "id": "D2"})

    # 多层：上层柱下方无柱无墙、楼梯洞口错开、管井不对位
    floor1 = audit_plan()
    floor1["stairs"] = []
    floor1["site"] = {}
    floor2 = audit_plan()
    floor2["openings"] = []
    floor2["columns"] = [{"id": "K9", "center": [5000, 2000], "width": 600, "depth": 600, "height": 3000}]
    floor2["stairs"] = [
        {
            "id": "S2",
            "box": [[4000, 500], [6000, 500], [6000, 2500], [4000, 2500]],
            "hole": [[4000, 500], [6000, 500], [6000, 2500], [4000, 2500]],
            "risers": 16,
            "riser_height": 175,
            "tread": 260,
        }
    ]
    floor2["rooms"] = [{"id": "R9", "name": "管道井", "area_m2": 2.0, "polygon": [[5000, 1000], [6000, 1000], [6000, 2000], [5000, 2000]]}]
    building = {"schema": "design-agent/building@1", "floors": [
        {"level": 1, "name": "一层", "elevation": 0, "plan": floor1},
        {"level": 2, "name": "二层", "elevation": 3000, "plan": floor2},
    ]}
    multi = pa.check_multi_floor(building, rules)
    items = {f["item"] for f in multi}
    check("上层柱下方无支撑", "上下层柱不对位" in items, True)
    check("楼梯洞口错开", "上下层楼梯洞口不对齐" in items, True)
    check("管井不对位", "管井上下不对位" in items, True)
    check("多层问题带楼层", {f.get("floor") for f in multi if f["item"] == "上下层柱不对位"}, {2})

    # 没有轴网、两层外轮廓又差很多时，逐项对位没有意义，只报一次对齐告警
    floor2b = audit_plan()
    floor2b["bounds"] = {"width": 4000, "depth": 2000}
    floor2b["openings"] = []
    floor2b["stairs"] = []
    floor2b["columns"] = [{"id": "K9", "center": [3000, 1000], "width": 600, "depth": 600, "height": 3000}]
    mismatch = {"schema": "design-agent/building@1", "floors": [
        {"level": 1, "name": "一层", "elevation": 0, "plan": audit_plan()},
        {"level": 2, "name": "二层", "elevation": 3000, "plan": floor2b},
    ]}
    outline = pa.check_multi_floor(mismatch, rules)
    check("外轮廓差太多时跳过逐项对位", any("外轮廓尺寸相差" in f["detail"] for f in outline), True)
    check("外轮廓差太多时不再报柱不对位", [f["item"] for f in outline if f["item"] == "上下层柱不对位"], [])

    with tempfile.TemporaryDirectory() as tmp:
        plan_path = Path(tmp) / "audit.plan.json"
        plan_path.write_text(json.dumps(audit_plan(), ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_audit.py"), "--plan", str(plan_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("单层审查退出码 1（有几何不满足）", proc.returncode, 1)
        data = json.loads((Path(tmp) / "audit.audit.json").read_text(encoding="utf-8"))
        check("输出 schema", data.get("schema"), "design-agent/plan-audit@1")
        check("输出记录平面路径", data.get("plan"), str(plan_path.resolve()))
        check("输出 findings 结构", all({"status", "item", "detail", "target"} <= set(f) for f in data["findings"]), True)
        check("同时写出 md 报告", (Path(tmp) / "audit.audit.md").exists(), True)

        building_path = Path(tmp) / "audit.building.json"
        building_path.write_text(json.dumps(building, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "plan_audit.py"), "--building", str(building_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("多层审查退出码 0 或 1", proc.returncode in (0, 1), True)
        data = json.loads((Path(tmp) / "audit.audit.json").read_text(encoding="utf-8"))
        check("多层输出记录 building 路径", data.get("building"), str(building_path.resolve()))
        check("多层输出带楼层列表", [f["level"] for f in data.get("floors", [])], [1, 2])
        check("多层输出含多层问题", any(f.get("category") == "multifloor" for f in data["findings"]), True)


def test_review_marks_preserved_across_rerun():
    section("审图结果重跑：review.issues（整改记录）原样保留")
    with tempfile.TemporaryDirectory() as tmp:
        plan_path = Path(tmp) / "marks.plan.json"
        plan_path.write_text(json.dumps(bedroom_plan(), ensure_ascii=False), encoding="utf-8")
        codecheck = SCRIPTS / "plan_codecheck.py"
        for run in range(2):
            subprocess.run(
                [sys.executable, str(codecheck), "--plan", str(plan_path), "--no-image"],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            if run == 0:
                json_path = Path(tmp) / "marks.codecheck.json"
                data = json.loads(json_path.read_text(encoding="utf-8"))
                data["review"] = {"issues": [{"key": "room:R1|卧室面积", "status": "fixed", "reason": "已改"}]}
                json_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        data = json.loads((Path(tmp) / "marks.codecheck.json").read_text(encoding="utf-8"))
        check(
            "规范初查重跑保留整改记录",
            (data.get("review") or {}).get("issues"),
            [{"key": "room:R1|卧室面积", "status": "fixed", "reason": "已改"}],
        )

        audit_plan_path = Path(tmp) / "marks-audit.plan.json"
        audit_plan_path.write_text(json.dumps(audit_plan(), ensure_ascii=False), encoding="utf-8")
        audit = SCRIPTS / "plan_audit.py"
        for run in range(2):
            subprocess.run(
                [sys.executable, str(audit), "--plan", str(audit_plan_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            if run == 0:
                json_path = Path(tmp) / "marks-audit.audit.json"
                data = json.loads(json_path.read_text(encoding="utf-8"))
                data["review"] = {"issues": [{"key": "opening:D2|门窗重叠", "status": "ignored", "reason": "现场确认"}]}
                json_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        data = json.loads((Path(tmp) / "marks-audit.audit.json").read_text(encoding="utf-8"))
        check(
            "综合审查重跑保留整改记录",
            (data.get("review") or {}).get("issues"),
            [{"key": "opening:D2|门窗重叠", "status": "ignored", "reason": "现场确认"}],
        )


def test_review_issue_marks():
    section("人工审核：待核项稳定 key + 逐条处理状态合入后保留")
    import plan_review_prep as prp
    import plan_revise as prv

    plan = bedroom_plan()
    plan["rooms"][0]["confidence"] = "low"
    issues = prp.collect_issues(plan)
    room_issue = next(i for i in issues if i.get("target") and i["target"]["kind"] == "room")
    check("待核项带稳定 key", room_issue.get("key"), "room:R1")
    keys = [i.get("key") for i in issues]
    check("key 不重复", len(keys), len(set(keys)))
    check("同一份图重新生成 key 不变", [i.get("key") for i in prp.collect_issues(plan)], keys)

    base = bedroom_plan()
    edited = bedroom_plan()
    edited["review"] = {
        "issues": [
            {"key": "room:R1", "status": "ignored", "reason": "现场复核过，图上标注就是 3.6㎡"},
            {"key": "wall:W1", "status": "fixed"},
            {"key": "wall:W2", "status": "也许"},
            {"status": "fixed"},
            {"key": "room:R1", "status": "fixed"},
        ]
    }
    revised, _report = prv.revise(base, edited)
    marks = revised["review"]["issues"]
    check("合入后保留逐条状态", [(m["key"], m["status"]) for m in marks], [("room:R1", "ignored"), ("wall:W1", "fixed")])
    check("保留忽略原因", marks[0].get("reason"), "现场复核过，图上标注就是 3.6㎡")
    check("非法状态 / 重复 key 被丢掉", len(marks), 2)
    check("没有标记时不写 issues 字段", "issues" in prv.revise(base, bedroom_plan())[0]["review"], False)


def test_report_codecheck_verdict():
    section("汇报：规范初查没做判定时，网页 / PPT 不能写成全部满足")
    import codecheck_view as cv

    web_script = ROOT / "resources" / "skills" / "report-pack" / "scripts" / "build_web_report.py"
    deck_script = ROOT / "resources" / "skills" / "report-pack" / "scripts" / "build_deck.py"

    judged = {
        "rules": "住宅户内基本尺寸",
        "rulesVersion": "2.0.0",
        "building_type": "residential",
        "covered": True,
        "findings": [
            {"status": "fail", "item": "门洞宽度", "location": "D1（户门）", "detail": "850mm / 要求 ≥900mm", "clause": "GB 55038-2025 第 4.1.14 条"},
            {"status": "pass", "item": "卧室面积", "location": "主卧", "detail": "12.00㎡ / 要求 ≥5㎡", "clause": "GB 55038-2025 第 4.1.1 条"},
        ],
    }
    uncovered = {"rules": "住宅户内基本尺寸", "rulesVersion": "2.0.0", "building_type": "education", "covered": False, "findings": []}
    unreliable = {"rules": "住宅户内基本尺寸", "rulesVersion": "2.0.0", "building_type": "residential", "covered": True, "room_coverage": 0.23, "findings": []}

    state = cv.judge(judged)
    check("有检查项时算做了判定", state["judged"], True)
    check("不满足项计数", state["counts"]["fail"], 1)
    check("规则库不覆盖时不判定", cv.judge(uncovered)["judged"], False)
    check("不覆盖的说明写明建筑类型", "教育" in cv.judge(uncovered)["summary"], True)
    check("房间占比过低时不判定", cv.judge(unreliable)["judged"], False)
    check("占比说明写出 23%", "23%" in cv.judge(unreliable)["summary"], True)
    check("findings 为空也不当成通过", cv.judge({"covered": True, "findings": []})["judged"], False)
    check("综合审查 judged=true 的空结果算已判定", cv.judge({"judged": True, "findings": []})["judged"], True)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_p = Path(tmp)
        base_manifest = {"title": "审图报告回归", "next_steps": ["复核门洞"]}

        def manifest_for(name, data, out_name):
            code_path = tmp_p / f"{name}.codecheck.json"
            code_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            manifest = dict(base_manifest, codecheck_json=str(code_path), out=str(tmp_p / out_name))
            manifest_path = tmp_p / f"{name}.deck.json"
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
            return manifest_path

        def render_web(name, data):
            manifest_path = manifest_for(name, data, f"{name}.html")
            out = tmp_p / f"{name}.html"
            proc = subprocess.run(
                [sys.executable, str(web_script), "--manifest", str(manifest_path), "--out", str(out)],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            check(f"网页生成（{name}）退出码 0", proc.returncode, 0)
            return out.read_text(encoding="utf-8") if out.exists() else ""

        html = render_web("judged", judged)
        check("网页列出不满足项", "门洞宽度" in html and "不满足" in html, True)
        check("网页不再显示「未发现不满足项」", "未发现不满足项" in html, False)

        html = render_web("uncovered", uncovered)
        check("网页写明本次没有做判定", "本次没有做判定" in html, True)
        check("规则库不覆盖时不写成全部满足", "全部满足" in html, False)
        check("规则库不覆盖时不显示「未发现不满足项」", "未发现不满足项" in html, False)

        html = render_web("sparse", unreliable)
        check("网页写出房间占比 23%", "23%" in html, True)
        check("房间不全时也写明没有做判定", "本次没有做判定" in html, True)

        try:
            import pptx
        except ImportError:
            print("  ⚠️ 没有 python-pptx，跳过 PPT 断言")
            return

        def render_deck(name, data):
            manifest_path = manifest_for(name, data, f"{name}.pptx")
            out = tmp_p / f"{name}.pptx"
            proc = subprocess.run(
                [sys.executable, str(deck_script), "--manifest", str(manifest_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            check(f"PPT 生成（{name}）退出码 0", proc.returncode, 0)
            if not out.exists():
                return ""
            prs = pptx.Presentation(str(out))
            texts = []
            for slide in prs.slides:
                for shape in slide.shapes:
                    if shape.has_text_frame:
                        texts.append(shape.text_frame.text)
                    if getattr(shape, "has_table", False):
                        texts += [cell.text for row in shape.table.rows for cell in row.cells]
            return "\n".join(texts)

        text = render_deck("judged", judged)
        check("PPT 列出不满足项", "门洞宽度" in text and "不满足" in text, True)
        check("PPT 有判定时不说「全部项目」", "全部项目" in text, False)

        text = render_deck("uncovered", uncovered)
        check("PPT 写明未做判定", "未做判定" in text, True)
        check("PPT 规则库不覆盖时不写「全部项目满足」", "全部项目" in text, False)

        text = render_deck("sparse", unreliable)
        check("PPT 房间不全时写明未做判定", "未做判定" in text and "23%" in text, True)
        check("PPT 房间不全时不写「全部项目满足」", "全部项目" in text, False)


def test_glb_and_web_report():
    print("\n第二批交付闭环：纯 Python GLB 兜底导出 + 单文件离线交互汇报 HTML 与自动校验")
    import struct
    glb_script = ROOT / "resources" / "skills" / "cad" / "scripts" / "plan_export_glb.py"
    web_script = ROOT / "resources" / "skills" / "report-pack" / "scripts" / "build_web_report.py"
    val_script = ROOT / "resources" / "skills" / "report-pack" / "scripts" / "validate_web_report.py"

    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        # 构造带飘窗、挑空、栏杆、室外台阶、坡道、女儿墙和腰线的 2 层 building.json
        f1 = {
            "schema": "design-agent/plan@1",
            "storey": {"height": 3600},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [8000, 0], "thickness": 200, "height": 3600},
                {"id": "W2", "start": [8000, 0], "end": [8000, 5000], "thickness": 200, "height": 3600},
                {"id": "W3", "start": [8000, 5000], "end": [0, 5000], "thickness": 200, "height": 3600},
                {"id": "W4", "start": [0, 5000], "end": [0, 0], "thickness": 200, "height": 3600},
            ],
            "openings": [
                {"id": "D1", "type": "door", "wall": "W1", "offset": 1200, "width": 1200, "height": 2200, "sill": 0},
                {"id": "C1", "type": "window", "window_style": "bay", "bay_depth": 600, "wall": "W1", "offset": 4000, "width": 2000, "height": 1800, "sill": 500},
            ],
            "rooms": [
                {"id": "R1", "name": "客厅", "type": "room", "polygon": [[100, 100], [7900, 100], [7900, 4900], [100, 4900]], "area_m2": 37.44},
            ],
            "roof": {"outline": [[-100, -100], [8100, -100], [8100, 5100], [-100, 5100]], "thickness": 120, "parapets": [{"start": [-100, -100], "end": [8100, -100], "thickness": 200, "height": 1100}]},
            "site": {
                "ground_elevation": -450,
                "apron": {"width": 800, "z": -450},
                "steps": [{"id": "ST1", "treads": [{"polygon": [[1000, -1200], [2600, -1200], [2600, -100], [1000, -100]], "z0": -450, "z1": -20}]}],
                "ramps": [{"id": "RP1", "segments": [{"start": [8200, -1500], "end": [8200, 2000], "width": 1500, "z0": -450, "z1": -20, "z_base": -450}]}],
                "canopies": [{"id": "CP1", "polygon": [[900, -1400], [2700, -1400], [2700, -100], [900, -100]], "z": 2600, "thickness": 160}],
            },
        }
        f2 = json.loads(json.dumps(f1))
        f2.pop("site")
        f2["rooms"] = [
            {"id": "R2", "name": "客厅上空", "type": "void", "polygon": [[100, 100], [4000, 100], [4000, 4900], [100, 4900]], "area_m2": 0.0, "void_area_m2": 18.7},
            {"id": "R3", "name": "主卧", "type": "room", "polygon": [[4000, 100], [7900, 100], [7900, 4900], [4000, 4900]], "area_m2": 18.7},
        ]
        f2["railings"] = [{"id": "L1", "style": "glass", "height": 1100, "points": [[4000, 100, 0], [4000, 4900, 0]]}]
        f2["roof"]["parapets"] = [{"start": [-100, -100], "end": [8100, -100], "thickness": 200, "height": 1200}]

        b_path = td_p / "demo.building.json"
        b_doc = {
            "schema": "design-agent/building@1",
            "units": "mm",
            "facade": {"cornices": [{"z": 3500, "height": 200, "projection": 180}]},
            "floors": [
                {"level": 1, "name": "首层", "elevation": 0, "height": 3600, "plan": f1},
                {"level": 2, "name": "二层", "elevation": 3600, "height": 3200, "plan": f2},
            ],
        }
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")

        # 1. 纯 Python 导出 GLB
        glb_path = td_p / "demo.glb"
        r_glb = subprocess.run([sys.executable, str(glb_script), "--input", str(b_path), "--out", str(glb_path)], capture_output=True, text=True, encoding="utf-8")
        check("plan_export_glb 退出码 0", r_glb.returncode, 0)
        glb_meta = json.loads(r_glb.stdout)
        raw = glb_path.read_bytes()
        magic, ver, total_len = struct.unpack("<4sII", raw[:12])
        check("GLB 文件头为合法 glTF 2.0", (magic, ver, total_len == len(raw)), (b"glTF", 2, True))
        check("GLB 包含墙/玻璃/场地/饰面等多材质网格且三角面 > 150", glb_meta["meshes"] >= 5 and glb_meta["triangles"] > 150, True)
        json_len = struct.unpack_from("<I", raw, 12)[0]
        glb_doc = json.loads(raw[20:20 + json_len])
        glb_objects = glb_doc.get("extras", {}).get("designAgent", {}).get("objects", [])
        opening_objects = [obj for obj in glb_objects if obj.get("kind") == "opening"]
        check(
            "GLB 导出为门窗写入 opening 构件记录（逐层）",
            sorted(obj.get("component_id") for obj in opening_objects),
            ["1/C1", "1/D1", "2/C1", "2/D1"],
        )
        check(
            "opening 构件带定位与宽高窗台元数据",
            any(
                obj.get("component_id") == "1/C1"
                and obj.get("wall") == "W1"
                and obj.get("opening_type") == "window"
                and obj.get("width") == 2000
                and obj.get("height") == 1800
                and obj.get("sill") == 500
                for obj in opening_objects
            ),
            True,
        )
        check("opening 构件带可拾取的材质三角面范围", all(obj.get("ranges") for obj in opening_objects), True)

        # 单层 plan.json 也必须带平屋面与女儿墙（曾因 is_top 只看 roofs 而漏掉）
        single = json.loads(json.dumps(f1))
        single.pop("site")  # 去掉室外场地，总高只反映 层高 + 屋面 + 女儿墙
        single_path = td_p / "single.plan.json"
        single_path.write_text(json.dumps(single, ensure_ascii=False), encoding="utf-8")
        r_one = subprocess.run([sys.executable, str(glb_script), "--input", str(single_path)], capture_output=True, text=True, encoding="utf-8")
        check("单层 plan.json 导出退出码 0", r_one.returncode, 0)
        one_meta = json.loads(r_one.stdout)
        check(
            "单层 plan.json 含屋面与女儿墙（总高 = 层高 + 屋面 + 女儿墙）",
            round(one_meta["bounds_m"][2], 2),
            round((3600 + 120 + 1100) / 1000.0, 2),
        )
        check(
            "单层 plan.json 未指定 --out 时写到同名 .glb",
            Path(one_meta["path"]).name,
            "single.glb",
        )

        # 2. 单文件离线交互汇报 HTML + 自动校验
        # 写一张 1×1 合法 PNG 作为效果图素材
        png_path = td_p / "render1.png"
        png_path.write_bytes(
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
            b"\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        manifest_path = td_p / "deck.json"
        manifest_path.write_text(json.dumps({
            "title": "现代教学楼与室内一体化方案",
            "subtitle": "方案汇报 · 离线交互版",
            "date": "2026-11-28",
            "building_json": str(b_path),
            "renders": [{"path": str(png_path), "caption": "主入口与客厅空间"}],
            "analysis": [{"title": "动线与挑空", "bullets": ["二层局部挑空形成通高客厅", "首层带无障碍坡道与雨篷"]}],
            "next_steps": ["确认外立面石材色号", "深化机电管综"],
        }, ensure_ascii=False), encoding="utf-8")

        html_path = td_p / "report.html"
        r_web = subprocess.run([sys.executable, str(web_script), "--manifest", str(manifest_path), "--out", str(html_path)], capture_output=True, text=True, encoding="utf-8")
        check("build_web_report 退出码 0", r_web.returncode, 0)
        web_meta = json.loads(r_web.stdout)
        check("离线 HTML 嵌入了 3D 交互视口与素材图片", (web_meta["has_3d_viewer"], web_meta["embedded_images"] >= 1, web_meta["chapter_count"] >= 4), (True, True, True))

        # 纯默认层高待核：档案没有确认层高数值，网页也必须显示待核与平面默认值
        pending_profile = td_p / "pending.project.json"
        pending_profile.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_source": "default",
            "storey_height_status": "pending",
            "storey_height_plan_mm": 2800,
        }, ensure_ascii=False), encoding="utf-8")
        pending_manifest = td_p / "pending.deck.json"
        pending_manifest.write_text(json.dumps({
            "title": "待核层高样例",
            "project_profile": str(pending_profile),
        }, ensure_ascii=False), encoding="utf-8")
        pending_html = td_p / "pending.html"
        r_pending = subprocess.run(
            [sys.executable, str(web_script), "--manifest", str(pending_manifest), "--out", str(pending_html)],
            capture_output=True, text=True, encoding="utf-8",
        )
        pending_text = pending_html.read_text(encoding="utf-8") if pending_html.exists() else ""
        check("build_web_report 纯默认待核层高退出码 0", r_pending.returncode, 0)
        check("网页纯默认层高显示待核", "待核（平面默认 2800 mm）" in pending_text, True)

        r_val = subprocess.run([sys.executable, str(val_script), "--manifest", str(manifest_path), "--html", str(html_path)], capture_output=True, text=True, encoding="utf-8")
        check("validate_web_report 正常通过", (r_val.returncode, json.loads(r_val.stdout)["ok"]), (0, True))

        # 篡改外链脚本 → 校验器必须拦截失败
        bad_html = td_p / "bad.html"
        bad_html.write_text(html_path.read_text(encoding="utf-8").replace("</head>", '<script src="https://cdn.example.com/x.js"></script></head>'), encoding="utf-8")
        r_bad = subprocess.run([sys.executable, str(val_script), "--manifest", str(manifest_path), "--html", str(bad_html)], capture_output=True, text=True, encoding="utf-8")
        check("validate_web_report 拦截外部 CDN 依赖", r_bad.returncode != 0 and json.loads(r_bad.stdout)["ok"] is False, True)

        good_html = html_path.read_text(encoding="utf-8")

        def reject(label, mutate):
            path = td_p / "tampered.html"
            path.write_text(mutate(good_html), encoding="utf-8")
            r = subprocess.run([sys.executable, str(val_script), "--manifest", str(manifest_path), "--html", str(path)], capture_output=True, text=True, encoding="utf-8")
            check(label, r.returncode != 0 and json.loads(r.stdout)["ok"] is False, True)

        reject(
            "validate_web_report 拦截协议相对外链",
            lambda s: s.replace("</head>", '<script src="//cdn.example.com/x.js"></script></head>'),
        )
        reject(
            "validate_web_report 拦截运行时 fetch 外链",
            lambda s: s.replace("</body>", "<script>fetch('https://cdn.example.com/api')</script></body>"),
        )
        reject(
            "validate_web_report 拦截章节序号断号",
            lambda s: re.sub(r'data-motion-index="2"', 'data-motion-index="9"', s, count=1),
        )


def test_layer_coverage_gate():
    print("\n图层覆盖率闸门：COVERAGE_GAP / UNMAPPED_SUSPECT / 显式排除")
    import plan_extract
    import plan_verify

    fake_plan = {
        "summary": {"walls": 4, "doors": 0, "windows": 0, "columns": 0, "rooms": 1, "axes": 0, "stairs": 0, "railings": 0},
        "walls": [],
        "openings": [],
        "columns": [],
        "rooms": [],
    }
    layer_counts = {
        "A-WALL": 16,
        "A-DOOR": 6,        # 映射了但产出 0 门 -> COVERAGE_GAP
        "WALL_NEW": 12,     # 未映射但命名疑似墙体且图元多 -> UNMAPPED_SUSPECT
        "DIM": 20,          # 辅助标注层 -> ignored_expected
        "LVTRY": 14,        # 卫生器具/洁具图层（lavatory） -> ignored_expected，不误报构件遗漏
        "LATRINE": 12,      # 卫生间器具图层（latrine） -> ignored_expected
    }
    roles = {"A-WALL": "wall", "A-DOOR": "door"}
    cov = plan_extract.build_layer_coverage(layer_counts, roles, fake_plan)
    check("识别出 1 个 COVERAGE_GAP (A-DOOR)", [g["layer"] for g in cov["coverage_gaps"]], ["A-DOOR"])
    check("识别出 1 个 UNMAPPED_SUSPECT (WALL_NEW)", [s["layer"] for s in cov["unmapped_suspect"]], ["WALL_NEW"])
    check("辅助层 DIM 归入 ignored_expected", [i["layer"] for i in cov["ignored_expected"]], ["DIM", "LVTRY", "LATRINE"])
    check("覆盖率分母只算该进模型的层（16 / (16+6+12)）", cov["mapped_entity_ratio"], round(16 / 34, 3))
    check("辅助层 DIM 的 20 个图元不进分母", cov["relevant_entities"], 34)

    fake_plan["layer_coverage"] = cov
    _, strict_issues, _ = plan_verify.check_layer_coverage(fake_plan, strict_coverage=True)
    check("严格模式拦截 2 项图层覆盖问题", len(strict_issues), 2)

    fake_plan["layer_exclusions"] = ["A-DOOR", "WALL_NEW"]
    _, after_excl, _ = plan_verify.check_layer_coverage(fake_plan, strict_coverage=True)
    check("显式声明排除后严格模式通过", len(after_excl), 0)


def test_curved_walls():
    section("弧形墙识别")
    import plan_core

    def arc_points(cx, cy, radius, a0, a1, step=2.0):
        pts = []
        angle = a0
        while angle < a1:
            pts.append((cx + radius * math.cos(math.radians(angle)), cy + radius * math.sin(math.radians(angle))))
            angle += step
        pts.append((cx + radius * math.cos(math.radians(a1)), cy + radius * math.sin(math.radians(a1))))
        return pts

    # 同心双弧（内 R2000 / 外 R2200，半圆），配上一段直墙
    inner = arc_points(6000, 2000, 2000, -90, 90)
    outer = arc_points(6000, 2000, 2200, -90, 90)
    records = {
        "wall": [
            {"type": "ARC", "points": inner, "closed": False, "layer": "WALL"},
            {"type": "ARC", "points": outer, "closed": False, "layer": "WALL"},
            {"type": "LINE", "points": [(0, 0), (6000, 0)], "closed": False, "layer": "WALL"},
            {"type": "LINE", "points": [(0, 200), (6000, 200)], "closed": False, "layer": "WALL"},
        ],
        "door": [],
        "window": [],
        "room": [],
    }
    plan = plan_core.build_plan(records, [])
    curved = [w for w in plan["walls"] if w.get("curve")]
    check("弧形墙识别为 1 段", len(curved), 1)
    if curved:
        wall = curved[0]
        check("弧形墙厚度", wall["thickness"], 200)
        check("弧形墙弧长", wall["length"], round(math.pi * 2100, 1), 1.0)
        check("弧形墙半径", wall["curve"]["radius"], 2100)
        check("弧形墙扫角", round(wall["curve"]["end_angle"] - wall["curve"]["start_angle"]), 180, 1)
    check("弧形墙写入 assumptions", any("弧形墙" in item for item in plan.get("assumptions", [])), True)

    # 只有单条弧线（缺另一侧墙线）：不进 plan.json，但必须明确警告，不能静默丢墙
    solo = {
        "wall": [
            {"type": "ARC", "points": inner, "closed": False, "layer": "WALL"},
            {"type": "LINE", "points": [(0, 0), (6000, 0)], "closed": False, "layer": "WALL"},
            {"type": "LINE", "points": [(0, 200), (6000, 200)], "closed": False, "layer": "WALL"},
        ],
        "door": [],
        "window": [],
        "room": [],
    }
    plan_solo = plan_core.build_plan(solo, [])
    check("未配对弧线有警告", any("弧线没有配到" in item for item in plan_solo.get("warnings", [])), True)
    check("未配对弧线不出墙", len([w for w in plan_solo["walls"] if w.get("curve")]), 0)

    # GLB 导出：弧形墙按弧线采样挤出，不能报错或丢墙
    import struct
    import subprocess
    glb_script = ROOT / "resources" / "skills" / "cad" / "scripts" / "plan_export_glb.py"
    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        plan_path = td_p / "curve.plan.json"
        glb_path = td_p / "curve.glb"
        plan_path.write_text(
            json.dumps(
                {
                    "schema": "design-agent/plan@1",
                    "bounds": {"width": 8000, "depth": 4000},
                    "storey": {"height": 2800},
                    "walls": [
                        {"id": "W1", "start": [0, 0], "end": [8000, 0], "thickness": 200, "height": 2800},
                        {
                            "id": "W2",
                            "start": [3000, 2000],
                            "end": [5000, 2000],
                            "thickness": 200,
                            "height": 2800,
                            "length": round(math.pi * 1000, 1),
                            "curve": {"center": [4000, 2000], "radius": 1000, "start_angle": 180, "end_angle": 360, "direction": 1},
                        },
                    ],
                    "openings": [],
                    "rooms": [],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        result = subprocess.run(
            [sys.executable, str(glb_script), "--input", str(plan_path), "--out", str(glb_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("弧形墙 GLB 导出退出码 0", result.returncode, 0)
        if result.returncode == 0:
            meta = json.loads(result.stdout)
            raw = glb_path.read_bytes()
            magic, ver, _total = struct.unpack("<4sII", raw[:12])
            check("弧形墙 GLB 文件头合法", (magic, ver), (b"glTF", 2))
            check("弧形墙 GLB 有三角面", meta["triangles"] > 0, True)

    # 回归测试（Bug 1）：一条逆时针弧 + 一条顺时针弧仍能正确配对，且弧形墙上的窗户可识别并导出 GLB
    cx, cy = 4000.0, 2000.0
    r_in, r_out = 2000.0, 2200.0
    # 内弧逆时针 0° -> 90°，外弧顺时针 90° -> 0°
    arc_ccw = [(cx + r_in * math.cos(math.radians(a)), cy + r_in * math.sin(math.radians(a))) for a in range(0, 91, 5)]
    arc_cw = [(cx + r_out * math.cos(math.radians(a)), cy + r_out * math.sin(math.radians(a))) for a in range(90, -1, -5)]
    # 弧形墙中段（35°~55°）加一樘窗
    win_pts = [
        (cx + (r_in + 40) * math.cos(math.radians(a)), cy + (r_in + 40) * math.sin(math.radians(a)))
        for a in (35, 45, 55)
    ] + [
        (cx + (r_out - 40) * math.cos(math.radians(a)), cy + (r_out - 40) * math.sin(math.radians(a)))
        for a in (55, 45, 35)
    ]
    cw_records = {
        "wall": [
            {"type": "ARC", "layer": "WALL", "points": arc_ccw, "closed": False, "length": 0.0},
            {"type": "ARC", "layer": "WALL", "points": arc_cw, "closed": False, "length": 0.0},
        ],
        "window": [
            {"type": "LWPOLYLINE", "layer": "WINDOW", "points": win_pts, "closed": True, "length": 0.0},
        ],
    }
    plan_cw = plan_core.build_plan(cw_records, [])
    cw_walls = [w for w in plan_cw["walls"] if w.get("curve")]
    check("顺逆时针同心弧配对成功", len(cw_walls), 1)
    if cw_walls:
        check("顺逆时针配对后统一逆时针 direction=1", cw_walls[0]["curve"]["direction"], 1)
        check("顺逆时针配对扫角约 90°", abs(cw_walls[0]["curve"]["end_angle"] - cw_walls[0]["curve"]["start_angle"]), 90.0, tol=1.5)
    cw_wins = [o for o in plan_cw["openings"] if o["type"] == "window" and cw_walls and o["wall"] == cw_walls[0]["id"]]
    check("弧形墙窗户洞口识别成功", len(cw_wins), 1)
    if cw_wins:
        expected_w = math.radians(20.0) * 2100.0
        check("弧形墙窗宽按弧长计算", cw_wins[0]["width"], expected_w, tol=60.0)

    # 带门窗洞口的弧形墙导出 GLB，应包含玻璃材质网格
    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        p_path = td_p / "curve_win.plan.json"
        g_path = td_p / "curve_win.glb"
        p_path.write_text(json.dumps(plan_cw, ensure_ascii=False), encoding="utf-8")
        res_win = subprocess.run(
            [sys.executable, str(glb_script), "--input", str(p_path), "--out", str(g_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        check("带窗弧形墙 GLB 导出退出码 0", res_win.returncode, 0)
        if res_win.returncode == 0:
            meta_w = json.loads(res_win.stdout)
            check("带窗弧形墙 GLB 三角面 > 40", meta_w["triangles"] > 40, True)

    # 弧形墙 + 直线墙围合房间：泛洪面积应贴近真实四分之一圆面积（而非弦长或失败）
    # 中心 (0, 0)，内半径 3000，外半径 3200，0°~90° 弧墙 + x=0 与 y=0 两条直墙围合扇形房间
    r1, r2 = 3000.0, 3200.0
    a_in = [(r1 * math.cos(math.radians(a)), r1 * math.sin(math.radians(a))) for a in range(0, 91, 5)]
    a_out = [(r2 * math.cos(math.radians(a)), r2 * math.sin(math.radians(a))) for a in range(0, 91, 5)]
    sector_records = {
        "wall": [
            # 底边直墙 y in [-200, 0], x in [-200, 3200]
            {"type": "LINE", "layer": "WALL", "points": [(-200.0, 0.0), (3200.0, 0.0)], "closed": False, "length": 3400.0},
            {"type": "LINE", "layer": "WALL", "points": [(-200.0, -200.0), (3200.0, -200.0)], "closed": False, "length": 3400.0},
            # 左边直墙 x in [-200, 0], y in [-200, 3200]
            {"type": "LINE", "layer": "WALL", "points": [(0.0, -200.0), (0.0, 3200.0)], "closed": False, "length": 3400.0},
            {"type": "LINE", "layer": "WALL", "points": [(-200.0, -200.0), (-200.0, 3200.0)], "closed": False, "length": 3400.0},
            # 右上弧形墙
            {"type": "ARC", "layer": "WALL", "points": a_in, "closed": False, "length": 0.0},
            {"type": "ARC", "layer": "WALL", "points": a_out, "closed": False, "length": 0.0},
        ]
    }
    plan_sector = plan_core.build_plan(sector_records, [{"text": "阳光房", "point": (1200.0, 1200.0)}])
    check("弧形墙围合房间识别成功", len(plan_sector["rooms"]), 1)
    if plan_sector["rooms"]:
        quarter_area = math.pi * (3.0 ** 2) / 4.0  # ~7.07 m²（弦长三角形仅 4.5 m²）
        check("弧形房间面积按弧采样接近 7.07㎡", plan_sector["rooms"][0]["area_m2"], round(quarter_area, 2), tol=0.6)


def test_curved_wall_downstream():
    section("弧形墙下游：建模核对 / 墙体体积 / 建筑外轮廓")
    import plan_core
    import plan_verify
    from plan_curve import expand_curved_walls

    def model_from_plan(plan):
        """按建模器的展开规则造一份 measure.json（SketchUp 建弧墙就是展开成弦段）。"""
        walls, openings = expand_curved_walls(plan.get("walls") or [], plan.get("openings") or [])
        return {
            "walls": [
                {
                    "id": w["id"],
                    "length": math.dist(w["start"], w["end"]),
                    "thickness": w["thickness"],
                    "height": w["height"],
                }
                for w in walls
            ],
            "openings": [
                {"id": o["id"], "wall": o["wall"], "width": o["width"], "sill": o["sill"], "height": o["height"]}
                for o in openings
            ],
            "columns": [],
            "rooms": [{"id": r["id"], "area_m2": r["area_m2"]} for r in plan.get("rooms", [])],
            "bounds_mm": {"width": plan["bounds"]["width"], "depth": plan["bounds"]["depth"]},
        }

    def double_line(a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        nx, ny = -dy / length * 100.0, dx / length * 100.0
        return [
            {"type": "LINE", "layer": "WALL", "points": [(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny)], "closed": False, "length": 0.0},
            {"type": "LINE", "layer": "WALL", "points": [(a[0] - nx, a[1] - ny), (b[0] - nx, b[1] - ny)], "closed": False, "length": 0.0},
        ]

    # D 形：底边直墙 + 半圆弧形外墙，屋面板外轮廓必须跟着弧走（以前弧墙被整段跳过，屋面只剩底边一条）
    r_in, r_out = 2900.0, 3100.0
    arc_in = [(3000.0 + r_in * math.cos(math.radians(a)), r_in * math.sin(math.radians(a))) for a in range(0, 181, 5)]
    arc_out = [(3000.0 + r_out * math.cos(math.radians(a)), r_out * math.sin(math.radians(a))) for a in range(0, 181, 5)]
    plan_d = plan_core.build_plan(
        {
            "wall": double_line((0.0, 0.0), (6000.0, 0.0))
            + [
                {"type": "ARC", "layer": "WALL", "points": arc_in, "closed": False, "length": 0.0},
                {"type": "ARC", "layer": "WALL", "points": arc_out, "closed": False, "length": 0.0},
            ]
        },
        [{"text": "大厅", "point": (3000.0, 1000.0)}],
    )
    outline = (plan_d.get("roof") or {}).get("outline")
    check("弧形外墙进入建筑外轮廓", bool(outline), True)
    if outline:
        area = abs(plan_core.polygon_area(outline)) / 1e6
        check("弧形外墙外轮廓面积接近半圆", round(area, 2), round(math.pi * 3.1 ** 2 / 2.0, 2), tol=1.2)
    _, d_issues = plan_verify.compare_plan(plan_d, model_from_plan(plan_d))
    check("弧形墙 plan / 模型核对无不一致", d_issues, [])

    # 弧形墙上的窗：一个洞口会被拆到多段弦上，核对仍应通过；墙体体积要按弧长而不是弦长算
    cx, cy = 4000.0, 2000.0
    win_in = [(cx + 2000.0 * math.cos(math.radians(a)), cy + 2000.0 * math.sin(math.radians(a))) for a in range(0, 91, 5)]
    win_out = [(cx + 2200.0 * math.cos(math.radians(a)), cy + 2200.0 * math.sin(math.radians(a))) for a in range(90, -1, -5)]
    win_pts = [
        (cx + 2040.0 * math.cos(math.radians(a)), cy + 2040.0 * math.sin(math.radians(a))) for a in (35, 45, 55)
    ] + [(cx + 2160.0 * math.cos(math.radians(a)), cy + 2160.0 * math.sin(math.radians(a))) for a in (55, 45, 35)]
    plan_w = plan_core.build_plan(
        {
            "wall": [
                {"type": "ARC", "layer": "WALL", "points": win_in, "closed": False, "length": 0.0},
                {"type": "ARC", "layer": "WALL", "points": win_out, "closed": False, "length": 0.0},
            ],
            "window": [{"type": "LWPOLYLINE", "layer": "WINDOW", "points": win_pts, "closed": True, "length": 0.0}],
        },
        [],
    )
    _, w_issues = plan_verify.compare_plan(plan_w, model_from_plan(plan_w))
    check("弧形墙开窗 plan / 模型核对无不一致", w_issues, [])
    curved = [w for w in plan_w["walls"] if w.get("curve")]
    if curved:
        wall = curved[0]
        openings_area = sum(
            o["width"] * wall["thickness"] * o["height"] for o in plan_w["openings"] if o["wall"] == wall["id"]
        )
        expected = (wall["length"] * wall["thickness"] * wall["height"] - openings_area) / 1e9
        got = plan_core.wall_net_volume_mm3(wall, plan_w["openings"]) / 1e9
        check("弧形墙体积按弧长计算", round(got, 4), round(expected, 4), tol=1e-4)


def test_plan_to_revit():
    section("plan.json → Revit 指令清单")
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "bedroom.plan.json"
        path.write_text(json.dumps(bedroom_plan(), ensure_ascii=False), encoding="utf-8")
        out = previt.build(path, None, None, True)
        building_path = Path(tmp) / "bedroom.building.json"
        building_path.write_text(
            json.dumps(
                {
                    "schema": "design-agent/building@1",
                    "units": "mm",
                    "floors": [
                        {"level": 1, "name": "首层", "elevation": 0, "plan": bedroom_plan()},
                        {"level": 2, "name": "二层", "elevation": 2800, "plan": bedroom_plan()},
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        multi = previt.build(building_path, None, None, True)

    check("标高数", out["summary"]["levels"], 1)
    check("墙数", out["summary"]["walls"], 4)
    check("洞口数", out["summary"]["openings"], 2)
    check("楼板数", out["summary"]["floors"], 1)
    check("房间数", out["summary"]["rooms"], 1)
    door, window = out["openings"]
    check("门中心 x（1500+900/2）", door["center"]["x"], 1950)
    check("门中心 y", door["center"]["y"], 0)
    check("门落地", door["sill"], 0)
    check("窗中心 x（4000-1750）", window["center"]["x"], 2250)
    check("窗中心 y", window["center"]["y"], 3000)
    check("窗台高", window["sill"], 900)
    check("墙高取层高", out["walls"][0]["height"], 2800)
    check("墙厚", out["walls"][0]["thickness"], 200)
    check("楼板边界点数", len(out["floors"][0]["boundaryPoints"]), 4)
    check("房间中心", out["rooms"][0]["location"], {"x": 2000.0, "y": 1500.0})

    check("building 标高", [lv["elevation"] for lv in multi["levels"]], [0, 2800])
    check("building 墙按层累计", multi["summary"]["walls"], 8)
    check("二层墙标高", multi["walls"][4]["elevation"], 2800)
    check("building 楼板按层", multi["summary"]["floors"], 2)


def test_p3_host_normalization():
    section("P3-1 三宿主共用前置展开层")
    plan = bedroom_plan()
    curved = {
        **plan,
        "walls": [
            {"id": "W3", "curve": {"center": [0, 0], "radius": 3000,
                                   "start_angle": 0, "end_angle": 30, "direction": 1},
             "thickness": 200, "height": 2800},
            *plan["walls"][1:],
        ],
        "openings": [{"id": "D1", "wall": "W3", "offset": 200, "width": 900,
                      "height": 2100, "sill": 0, "type": "door"}],
    }
    out = pnh.normalize_level(curved)
    check("弧墙展开成弦段", len([w for w in out["walls"] if w["id"].startswith("W3-")]), 6)
    check("洞口按弧长拆到弦段", len([o for o in out["openings"] if o["wall"].startswith("W3-")]) > 0, True)
    check("原墙未被改写", curved["walls"][0].get("curve") is not None, True)
    check("楼板真实轮廓", out["floor_polygons"], [[[0.0, 0.0], [4000.0, 0.0], [4000.0, 3000.0], [0.0, 3000.0]]])

    two_rooms = {**plan, "rooms": [
        {**plan["rooms"][0], "id": "R1", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]},
        {**plan["rooms"][0], "id": "R2", "polygon": [[4200, 0], [8200, 0], [8200, 3000], [4200, 3000]]},
    ]}
    normalized = pnh.normalize_level(two_rooms)
    check("两间房之间的内墙不丢第二间楼板", len(normalized["floor_polygons"]), 2)
    check("第二间楼板 x 范围保留", max(p[0] for p in normalized["floor_polygons"][1]), 8200.0)

    upper = {
        **plan,
        "roof": {"outline": plan["rooms"][0]["polygon"]},
        "rooms": [{**plan["rooms"][0], "stair_cuts": [{"stair": "S2",
                    "polygon": [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]]}]}],
    }
    below = {**plan,
             "stairs": [{"id": "S1", "hole": [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]]}]}
    holes = pnh.floor_holes(pnh.normalize_level(upper), pnh.normalize_level(below))
    check("上层楼板挖楼梯洞（跨层 id 不同也认）", len(holes), 1)
    check("下层没对应楼梯时不挖", pnh.floor_holes(pnh.normalize_level(upper), pnh.normalize_level(plan)), [])

    l_upper = {**upper, "roof": {"outline": [[0, 0], [500, 0], [500, 500], [0, 500]]}}
    check("楼梯洞不在上层轮廓内时不挖", pnh.floor_holes(pnh.normalize_level(l_upper), pnh.normalize_level(below)), [])


def test_p3_floor_polygon_contract():
    section("P3 三轮复验：floor_polygons/floor_outline 契约与多环链路")
    plan = bedroom_plan()
    # 契约：floor_polygons 恒为环列表，floor_outline 恒为单个 2D 环
    with_roof = pnh.normalize_level({**plan, "roof": {"outline": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}})
    check("有 roof.outline 时 polygons 是环列表", len(with_roof["floor_polygons"]), 1)
    check("有 roof.outline 时 outline 是 2D 环", len(with_roof["floor_outline"]), 4)

    three_rooms = {**plan, "rooms": [
        {**plan["rooms"][0], "id": f"R{i + 1}",
         "polygon": [[i * 4200, 0], [i * 4200 + 4000, 0], [i * 4200 + 4000, 3000], [i * 4200, 3000]]}
        for i in range(3)
    ]}
    norm3 = pnh.normalize_level(three_rooms)
    check("3 间房 polygons 有 3 环", len(norm3["floor_polygons"]), 3)
    check("floor_outline 取第一环", norm3["floor_outline"] == norm3["floor_polygons"][0], True)

    # Revit 3 间房（无 roof.outline）曾因把 3D 环列表当 2D 点列做 p[0]*scale 直接 TypeError
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "plan.json"
        path.write_text(json.dumps(three_rooms, ensure_ascii=False), encoding="utf-8")
        instructions = previt.build(path, None, None, True)
    check("Revit 3 间房建 3 块楼板", instructions["summary"]["floors"], 3)

    # Revit 多层 units='m' 的 elevation 必须换算毫米（2.8m → 2800mm）
    building_m = {
        "schema": "design-agent/building@1", "units": "m",
        "floors": [
            {"level": 1, "name": "一层", "elevation": 0.0, "plan": bedroom_plan()},
            {"level": 2, "name": "二层", "elevation": 2.8, "plan": bedroom_plan()},
        ],
    }
    m_instr = _build_revit_from(building_m)
    check("Revit m 单位标高换算", [lv["elevation"] for lv in m_instr["levels"]], [0.0, 2800.0])

    # stairs_up 的 3 间房上层轮廓：3D 环列表喂 point_in_polygon 曾 ValueError
    below = {**plan, "stairs": [{"id": "S1", "hole": [[500, 500], [1500, 500], [1500, 1500], [500, 1500]]}]}
    up = pnh.stairs_up(pnh.normalize_level(below), norm3)
    check("3 间房上层轮廓下楼梯洞仍判通", len(up), 1)
    out_of = pnh.stairs_up(pnh.normalize_level(below), pnh.normalize_level(three_rooms), )
    check("洞在轮廓内才通", len(out_of), 1)


def test_p3_revit_measure_loop():
    section("P3-1 Revit measure → plan_verify ±5mm 闭环")
    plan = bedroom_plan()
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "plan.json"
        path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        out_path = Path(tmp) / "revit-plan.json"
        instructions = previt.build(path, None, None, True)
        out_path.write_text(json.dumps(instructions, ensure_ascii=False), encoding="utf-8")
        measured = previt.measure(out_path, path)
        measure_path = Path(tmp) / "measure.json"
        measure_path.write_text(json.dumps(measured, ensure_ascii=False), encoding="utf-8")
        passed, issues = pv.compare(plan, measured)
    check("measure 回读无差异", issues, [])
    check("measure 通过项数", passed > 0, True)
    check("measure 墙长", measured["walls"][0]["length"], 4000)
    check("measure 洞口 id 保留", [o["id"] for o in measured["openings"]], ["D1", "N1"])
    check("measure 房间面积", measured["rooms"][0]["area_m2"], 12.0)


def _two_floor_building():
    base = bedroom_plan()
    first = json.loads(json.dumps(base))
    second = json.loads(json.dumps(base))
    second["rooms"][0]["id"] = "R2"
    second["rooms"][0]["name"] = "二层卧室"
    return {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": 1, "name": "一层", "elevation": 0, "plan": first},
            {"level": 2, "name": "二层", "elevation": 2800, "plan": second},
        ],
    }


def _build_revit_from(building):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "building.json"
        path.write_text(json.dumps(building, ensure_ascii=False), encoding="utf-8")
        return previt.build(path, None, None, True)


def test_p3_measure_levels_and_unit_defaults():
    section("P3 复验：层号 / 单位默认值 / Rhino 包围盒")
    building = _two_floor_building()
    instructions = _build_revit_from(building)
    check("Revit 层号取自 building.level", [lv["sourceLevel"] for lv in instructions["levels"]], [1, 2])
    check("Blender 层号取自 building.level", [lv[3] for lv in __import__('plan_to_blender')._iter_levels(building)], [1, 2])
    check("Rhino 层号取自 building.level", [lv[3] for lv in prhino._iter_levels(building)], [1, 2])
    check("Rhino 层号回读", prhino.measure_levels(building), [1, 2])
    check("Revit m 单位缺省墙厚不变", previt._default_thickness_mm(), 200.0)
    check("Revit m 单位缺省层高不变", previt._default_height_mm(), 3000.0)

    class P:
        def __init__(self, x, y, z):
            self.X, self.Y, self.Z = x, y, z

    dims = [P(x, y, z) for x, y, z in [
        (0, 0, 0), (4, 0, 0), (4, 3, 0), (0, 3, 0),
        (0, 0, 2.8), (4, 0, 2.8), (4, 3, 2.8), (0, 3, 2.8),
    ]]
    check("Rhino 8 点包围盒 X", prhino.bounding_dims_mm(dims)[0], 4.0)
    check("Rhino 8 点包围盒 Y", prhino.bounding_dims_mm(dims)[1], 3.0)
    check("Rhino 8 点包围盒 Z", prhino.bounding_dims_mm(dims)[2], 2.8)
    check("Rhino 南北墙按自身轴向读长厚", prhino.wall_spans_mm(dims, 1.0, (0, 0), (0, 3)), (3.0, 4.0))


def test_p3_two_floor_measure_loop():
    section("P3 复验：双层 building.json 的 measure → plan_verify 闭环")
    building = _two_floor_building()
    instructions = _build_revit_from(building)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "revit-plan.json"
        out.write_text(json.dumps(instructions, ensure_ascii=False), encoding="utf-8")
        measured = previt.measure(out)
    levels = [f["level"] for f in measured["floors"]]
    check("measure 层号与 plan_verify 配对", levels, [1, 2])
    passed, issues = pv.compare(building, measured)
    check("双层 measure 无差异", issues, [])
    check("双层 measure 通过项数 >0", passed > 0, True)


def test_pipeline_status():
    import hashlib
    from PIL import Image
    from pptx import Presentation
    from openpyxl import Workbook

    def make_deck(directory):
        deck = Presentation()
        deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text = "审计样例"
        deck.save(directory / "方案汇报.pptx")

    def bind_project(directory, *, codecheck=True, quantity=True, height=3000,
                     height_source="explicit", height_status="confirmed", room_name="房间"):
        directory.mkdir(parents=True, exist_ok=True)
        plan = {
            "schema": "design-agent/plan@1",
            "bounds": {"width": 4000, "depth": 3000},
            "storey": {"height": height, "height_source": height_source, "height_status": height_status},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": height},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": height},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": height},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": height},
            ],
            "rooms": [{"id": "R1", "name": room_name, "area_m2": 8, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }
        plan_path = directory / "plan.json"
        plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        profile = {
            "schema": "design-agent/project@1",
            "title": "测试项目",
            "plan_file": str(plan_path.resolve()),
            "plan_sha256": plan_hash,
            "storey_height_mm": height,
            "storey_height_source": "plan",
            "storey_height_status": height_status,
        }
        (directory / "project.json").write_text(json.dumps(profile, ensure_ascii=False), encoding="utf-8")
        if codecheck:
            write_codecheck(directory)
        if quantity:
            write_quantity(directory)
        return plan_path, plan_hash

    def write_codecheck(directory, *, height=3000, status="confirmed", image=None):
        plan_path = directory / "plan.json"
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        if image is not None:
            Image.new("RGB", (5, 5)).save(image)
        (directory / "codecheck.json").write_text(json.dumps({
            "plan": str(plan_path.resolve()),
            "planSha256": plan_hash,
            "storeyHeight": height,
            "heightStatus": status,
            "image": str(image.resolve()) if image is not None else None,
            "findings": [{"status": "pass"}],
        }, ensure_ascii=False), encoding="utf-8")

    def quote_payload(price=100):
        total = round(8 * price, 2)
        return {
            "complete": True,
            "totalLabel": "合计",
            "currency": "CNY",
            "note": "",
            "lines": [{
                "category": "地面",
                "code": "F01",
                "name": "地砖铺贴",
                "spec": "600×600",
                "unit": "㎡",
                "basis": "floor_area_all",
                "basisLabel": "全部地面面积",
                "qty": 8,
                "waste": 0,
                "price": price,
                "amount": total,
                "gap": "",
            }],
            "subtotal": total,
            "fees": [],
            "total": total,
            "missing": [],
            "coverage": {"total": 1, "priced": 1, "unpriced": [], "lumpSum": 0, "inferredBasis": 0},
        }

    def write_quantity(directory, *, height=3000, status="confirmed", quote=None, quantities=None):
        plan_path = directory / "plan.json"
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        payload = {
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path.resolve()), "planSha256": plan_hash},
            "parameters": {"storey_height": height, "storey_height_status": status},
            "quantities": quantities or {"floor_area_all": 8},
        }
        if quote is not None:
            payload["quote"] = quote
        (directory / "quantity.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    def write_deck(directory, profile_ref=None, **extra):
        (directory / "deck.json").write_text(json.dumps({
            "title": "样例",
            "project_profile": str(profile_ref or (directory / "project.json").resolve()),
            **extra,
        }, ensure_ascii=False), encoding="utf-8")

    def write_quote(directory, *, height=3000, status="confirmed", price=100, include_quote=True):
        plan_path = directory / "plan.json"
        result = {
            "rooms": [],
            "quantities": {"floor_area_all": 8},
            "door_schedule": {},
            "window_schedule": {},
            "assumptions": [],
            "parameters": {
                "storey_height": height,
                "storey_height_status": status,
                "storey_height_source": "plan",
            },
        }
        quote = quote_payload(price) if include_quote else None
        pq.write_xlsx(directory / "quote.xlsx", str(plan_path), result, quote)

    def write_media(directory):
        Image.new("RGB", (5, 5)).save(directory / "moodboard.png")
        (directory / "renders").mkdir(exist_ok=True)
        Image.new("RGB", (5, 5)).save(directory / "renders" / "客厅.png")

    section("report-pack 阶段检查")
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        empty = pstat.inspect(folder, None, None)
        check("空目录下一步", empty["nextStage"], 1)
        check("空目录无 PPT", empty["deliverables"]["pptx"], False)

        broken = folder / "broken"
        (broken / "renders").mkdir(parents=True)
        for f in ("project.json", "plan.json", "codecheck.json", "quantity.json", "moodboard.png",
                  "renders/1.jpg", "deck.json", "fake.pptx"):
            (broken / f).touch()
        check("空占位文件不得通过", any(x["done"] for x in pstat.inspect(broken, None, None)["stages"]), False)
        for f in broken.rglob("*"):
            if f.is_file():
                f.write_bytes(b"x")
        check("损坏文件不得通过", any(x["done"] for x in pstat.inspect(broken, None, None)["stages"]), False)

        bind_project(folder)
        write_media(folder)
        partial = pstat.inspect(folder, None, None)
        check("前六阶段完成后的下一步", partial["nextStage"], 7)
        check("工程量已识别", partial["deliverables"]["quantity"], True)
        check("默认无报价", partial["deliverables"]["quote"], False)
        check("效果图计数", len(next(s for s in partial["stages"] if s["stage"] == 6)["evidence"]), 1)

        write_deck(folder)
        make_deck(folder)
        done = pstat.inspect(folder, None, None)
        check("全部完成后无下一步", done["nextStage"], None)
        check("PPT 已识别", done["deliverables"]["pptx"], True)

        # 验收记录/项目版本核对：未 import_plan、平面变更、混入别的项目产物都应判未完成
        versioned = folder / "versioned"
        bind_project(versioned)
        write_media(versioned)
        write_deck(versioned)
        make_deck(versioned)
        profile_path = versioned / "project.json"
        profile = json.loads(profile_path.read_text(encoding="utf-8"))
        profile.pop("plan_sha256", None)
        profile_path.write_text(json.dumps(profile, ensure_ascii=False), encoding="utf-8")
        unaccepted = pstat.inspect(versioned, None, None)
        check("缺平面验收记录不得通过第 2 阶段", unaccepted["nextStage"], 2)
        check("提示重新 import_plan", "import_plan" in unaccepted["nextHint"], True)

        other = folder / "other"
        other_plan, _ = bind_project(other, codecheck=False, quantity=False)
        bind_project(versioned)
        (versioned / "codecheck.json").write_text(json.dumps({
            "plan": str(other_plan.resolve()),
            "planSha256": hashlib.sha256(other_plan.read_bytes()).hexdigest(),
            "storeyHeight": 3000,
            "heightStatus": "confirmed",
            "findings": [{"status": "pass"}],
        }, ensure_ascii=False), encoding="utf-8")
        wrong_project = pstat.inspect(versioned, None, None)
        check("别的项目初查产物不得通过第 3 阶段", next(s for s in wrong_project["stages"] if s["stage"] == 3)["done"], False)
        check("初查不一致提示重跑", "不一致" in wrong_project["nextHint"], True)

        write_codecheck(versioned)
        write_quantity(versioned, height=2800)
        wrong_height = pstat.inspect(versioned, None, None)
        check("层高不一致的工程量不得通过第 4 阶段", next(s for s in wrong_height["stages"] if s["stage"] == 4)["done"], False)
        check("工程量不一致提示重跑", "不一致" in next(s for s in wrong_height["stages"] if s["stage"] == 4)["hint"], True)

        write_quantity(versioned)
        write_deck(versioned, profile_ref=other / "project.json")
        make_deck(versioned)
        wrong_deck = pstat.inspect(versioned, None, None)
        check("deck 绑定别的项目档案不得通过第 7 阶段", wrong_deck["nextStage"], 7)
        check("deck 绑定错误提示 project_profile", "project_profile" in wrong_deck["nextHint"], True)

        # 缺层高确认状态视为旧格式/被删改产物，不再按兼容放行
        legacy = folder / "legacy"
        bind_project(legacy)
        write_media(legacy)
        write_deck(legacy)
        make_deck(legacy)
        legacy_cc = json.loads((legacy / "codecheck.json").read_text(encoding="utf-8"))
        legacy_cc.pop("heightStatus", None)
        (legacy / "codecheck.json").write_text(json.dumps(legacy_cc, ensure_ascii=False), encoding="utf-8")
        legacy_q = json.loads((legacy / "quantity.json").read_text(encoding="utf-8"))
        legacy_q["parameters"].pop("storey_height_status", None)
        (legacy / "quantity.json").write_text(json.dumps(legacy_q, ensure_ascii=False), encoding="utf-8")
        legacy_state = pstat.inspect(legacy, None, None)
        check(
            "缺少层高确认状态的初查不得通过第 3 阶段",
            next(s for s in legacy_state["stages"] if s["stage"] == 3)["done"],
            False,
        )
        check(
            "缺少层高确认状态的工程量不得通过第 4 阶段",
            next(s for s in legacy_state["stages"] if s["stage"] == 4)["done"],
            False,
        )
        check(
            "缺层高状态提示与当前版本不一致",
            "不一致" in next(s for s in legacy_state["stages"] if s["stage"] == 3)["hint"],
            True,
        )

        # 工程量 JSON 外层 parameters 与内层 quantities.parameters 必须一致，矛盾时不得通过验收
        nested = folder / "nested-status"
        bind_project(nested)
        write_media(nested)
        write_deck(nested)
        make_deck(nested)
        nested_path = nested / "quantity.json"
        nested_q = json.loads(nested_path.read_text(encoding="utf-8"))
        nested_q["quantities"]["parameters"] = {"storey_height": 3000, "storey_height_status": "pending"}
        nested_path.write_text(json.dumps(nested_q, ensure_ascii=False), encoding="utf-8")
        check(
            "工程量 JSON 内外层确认状态矛盾不得通过第 4 阶段",
            next(s for s in pstat.inspect(nested, None, None)["stages"] if s["stage"] == 4)["done"],
            False,
        )
        nested_q["quantities"]["parameters"] = {"storey_height": 2800, "storey_height_status": "confirmed"}
        nested_path.write_text(json.dumps(nested_q, ensure_ascii=False), encoding="utf-8")
        check(
            "工程量 JSON 内外层层高矛盾不得通过第 4 阶段",
            next(s for s in pstat.inspect(nested, None, None)["stages"] if s["stage"] == 4)["done"],
            False,
        )
        nested_q["parameters"]["storey_height_status"] = "pending"
        nested_q["quantities"]["parameters"] = {"storey_height": 3000, "storey_height_status": "confirmed"}
        nested_path.write_text(json.dumps(nested_q, ensure_ascii=False), encoding="utf-8")
        check(
            "工程量 JSON 外层待核内层确认矛盾不得通过第 4 阶段",
            next(s for s in pstat.inspect(nested, None, None)["stages"] if s["stage"] == 4)["done"],
            False,
        )
        nested_q["parameters"]["storey_height_status"] = "confirmed"
        nested_path.write_text(json.dumps(nested_q, ensure_ascii=False), encoding="utf-8")
        check(
            "工程量 JSON 内外层一致可通过第 4 阶段",
            next(s for s in pstat.inspect(nested, None, None)["stages"] if s["stage"] == 4)["done"],
            True,
        )

        skipdir = folder / "skip"
        bind_project(skipdir, codecheck=False, quantity=False)
        write_media(skipdir)
        write_deck(skipdir)
        make_deck(skipdir)
        skipped = pstat.inspect(skipdir, None, None, {3, 4})
        check("跳过 3/4 后无下一步", skipped["nextStage"], None)
        check(
            "跳过阶段已标记",
            [s["skipped"] for s in skipped["stages"] if s["stage"] in (3, 4)],
            [True, True],
        )
        check(
            "未跳过阶段未标记",
            next(s for s in skipped["stages"] if s["stage"] == 5)["skipped"],
            False,
        )

        default_state = pstat.inspect(skipdir, None, None)
        check("默认下一步是规范", default_state["nextStage"], 3)
        check(
            "工程量默认未完成",
            next(s for s in default_state["stages"] if s["stage"] == 4)["done"],
            False,
        )

        write_quantity(skipdir)
        os.utime(skipdir / "方案汇报.pptx", (1, 1))
        check("过期汇报须重做", pstat.inspect(skipdir, None, None, {3})["nextStage"], 7)
        make_deck(skipdir)
        with_qty = pstat.inspect(skipdir, None, None, {3})
        check("补工程量后无下一步", with_qty["nextStage"], None)
        check("工程量已识别（跳过规范）", with_qty["deliverables"]["quantity"], True)
        with_quote = pstat.inspect(skipdir, None, None, {3}, with_quote=True)
        check("要报价时下一步是工程量", with_quote["nextStage"], 4)
        # 没有报价内容的纯工程量 Excel 不得冒充报价单
        write_quote(skipdir, include_quote=False)
        make_deck(skipdir)
        pure_quantity = pstat.inspect(skipdir, None, None, {3}, with_quote=True)
        check("纯工程量 Excel 不得通过报价检查", pure_quantity["nextStage"], 4)
        check("纯工程量 Excel 提示重新生成报价", "报价单" in pure_quantity["nextHint"], True)
        check("纯工程量 Excel 不计入报价交付物", pure_quantity["deliverables"]["quote"], False)
        # 无关 Excel（没有版本绑定表）不得冒充报价单
        Workbook().save(skipdir / "quote.xlsx")
        make_deck(skipdir)
        unrelated = pstat.inspect(skipdir, None, None, {3}, with_quote=True)
        check("无关 Excel 不得通过报价检查", unrelated["nextStage"], 4)
        check("无关 Excel 提示重新生成报价", "报价单" in unrelated["nextHint"], True)
        check("无关 Excel 不计入报价交付物", unrelated["deliverables"]["quote"], False)
        write_quote(skipdir)
        make_deck(skipdir)
        quoted = pstat.inspect(skipdir, None, None, {3}, with_quote=True)
        check("补报价后无下一步", quoted["nextStage"], None)
        check("报价已识别", quoted["deliverables"]["quote"], True)

        # 同一份图纸：JSON 报价单价与 Excel 单价必须一致
        quotecheck = folder / "quotecheck"
        bind_project(quotecheck)
        write_media(quotecheck)
        write_deck(quotecheck)
        make_deck(quotecheck)
        write_quantity(quotecheck, quote=quote_payload(100))
        write_quote(quotecheck, price=250)
        make_deck(quotecheck)
        mismatch = pstat.inspect(quotecheck, None, None, with_quote=True)
        check("Excel 单价与 JSON 报价不一致不得通过", mismatch["nextStage"], 4)
        check("报价内容不一致提示重新生成", "报价单" in mismatch["nextHint"], True)
        write_quote(quotecheck, price=100)
        make_deck(quotecheck)
        matched = pstat.inspect(quotecheck, None, None, with_quote=True)
        check("报价内容一致后可通过", matched["nextStage"], None)

        # 合计被改成常数 9999（公式链断裂）不得通过
        from openpyxl import load_workbook
        wb = load_workbook(quotecheck / "quote.xlsx")
        ws = wb["报价单"]
        for row in ws.iter_rows():
            if row[2].value == "合计":
                row[8].value = 9999
                break
        wb.save(quotecheck / "quote.xlsx")
        make_deck(quotecheck)
        tampered_total = pstat.inspect(quotecheck, None, None, with_quote=True)
        check("报价合计被篡改不得通过", tampered_total["nextStage"], 4)
        check("报价合计篡改提示重新生成", "报价单" in tampered_total["nextHint"], True)

        # 历史报价 JSON 与当前报价并存时，当前报价仍应通过
        history = folder / "history"
        bind_project(history)
        write_media(history)
        write_deck(history)
        make_deck(history)
        plan_path = history / "plan.json"
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        old_quote_payload = {
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path.resolve()), "planSha256": plan_hash},
            "parameters": {"storey_height": 3000, "storey_height_status": "confirmed"},
            "quantities": {"floor_area_all": 8},
            "quote": quote_payload(100),
        }
        (history / "old.quote.json").write_text(json.dumps(old_quote_payload, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        write_quantity(history, quote=quote_payload(250))
        time.sleep(0.02)
        write_quote(history, price=250)
        make_deck(history)
        ambiguous = pstat.inspect(history, None, None, with_quote=True)
        check("多份不同报价未指定引用时不得任选", ambiguous["nextStage"], 4)
        check("多版本提示明确绑定报价", "quantity_json" in ambiguous["nextHint"], True)
        write_deck(history, quantity_json="quantity.json")
        make_deck(history)
        historical = pstat.inspect(history, None, None, with_quote=True)
        check("历史报价 JSON 不干扰当前报价验收", historical["nextStage"], None)

        write_quote(history, price=100)
        make_deck(history)
        mismatch = pstat.inspect(history, None, None, with_quote=True)
        check("Excel 只匹配旧报价时拦截", mismatch["nextStage"], 4)
        check("错配的 Excel 不作为交付物", mismatch["deliverables"]["quote"], False)
        # 切换到先生成的报价，再更新另一份报价，不能让文件时间决定当前版本。
        write_deck(history, quantity_json="old.quote.json")
        make_deck(history)
        check("明确引用早先的报价仍可通过", pstat.inspect(history, None, None, with_quote=True)["nextStage"], None)
        write_quote(history, price=250)
        make_deck(history)
        check("Excel 只匹配更晚的非引用报价时拦截", pstat.inspect(history, None, None, with_quote=True)["nextStage"], 4)

        (history / "quote.xlsx").rename(history / "old.quote.xlsx")
        write_quote(history, price=100)
        make_deck(history)
        check("其他历史 Excel 不能替代错误的同名工作簿", pstat.inspect(history, None, None, with_quote=True)["nextStage"], 4)
        write_deck(history, quantity_json="quantity.json")
        make_deck(history)
        check("标准命名的报价也必须核对当前 quote.xlsx", pstat.inspect(history, None, None, with_quote=True)["nextStage"], 4)

        # 使用真实计价和 Excel 公式，逐项检查小数数量、损耗、半分及费用。
        priced = folder / "rounding"
        priced_plan, _ = bind_project(priced, height=3200, quantity=False, codecheck=False)
        write_media(priced)
        write_deck(priced, quantity_json="quantity.json")
        result = pq.compute(json.loads(priced_plan.read_text(encoding="utf-8")))
        prices = {"items": [
            {"name": "墙体", "basis": "wall_volume", "factor": 1.03, "price": 100},
            {"name": "包干", "qty": 1, "waste": 0.005, "price": 1},
        ], "fees": [{"name": "管理费", "rate": 0.5}]}
        quote = pq.price(result, prices)
        check("系数调整后按表内工程量计价", quote["lines"][0]["amount"], 923.00, tol=0)
        check("损耗产生半分按 Excel 进位", quote["lines"][1]["amount"], 1.01, tol=0)
        check("费用半分按 Excel 进位", quote["fees"][0]["amount"], 462.01, tol=0)
        check("明细和费用先舍入再累加", quote["total"], 1386.02, tol=0)
        write_quantity(priced, height=3200, quote=quote, quantities=result["quantities"])
        pq.write_xlsx(priced / "quote.xlsx", priced_plan, result, quote)
        make_deck(priced)
        check("小数报价生成后可直接验收", pstat.inspect(priced, None, None, {3}, with_quote=True)["nextStage"], None)
        quote["total"] += 0.01
        write_quantity(priced, height=3200, quote=quote, quantities=result["quantities"])
        make_deck(priced)
        check("合计差一分钱也能发现", pstat.inspect(priced, None, None, {3}, with_quote=True)["nextStage"], 4)

        # 重新生成纯工程量 JSON 后，更早的旧报价 JSON 视为历史记录
        history2 = folder / "history2"
        bind_project(history2)
        write_media(history2)
        write_deck(history2)
        make_deck(history2)
        plan_path2 = history2 / "plan.json"
        plan_hash2 = hashlib.sha256(plan_path2.read_bytes()).hexdigest()
        (history2 / "old.quote.json").write_text(json.dumps({
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path2.resolve()), "planSha256": plan_hash2},
            "parameters": {"storey_height": 3000, "storey_height_status": "confirmed"},
            "quantities": {"floor_area_all": 8},
            "quote": quote_payload(100),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        write_quantity(history2)
        time.sleep(0.02)
        write_quote(history2, price=250)
        make_deck(history2)
        stale_old = pstat.inspect(history2, None, None, with_quote=True)
        check("重新算量后旧报价不干扰新报价", stale_old["nextStage"], None)

        # 层高冲突（档案 3300 / 图纸 2800 标记待核）即使其余产物齐全也不得交付
        conflict = folder / "conflict"
        conflict_plan, _ = bind_project(conflict, height=3300)
        plan_doc = json.loads(conflict_plan.read_text(encoding="utf-8"))
        plan_doc["storey"] = {"height": 2800, "height_source": "explicit", "height_status": "confirmed"}
        conflict_plan.write_text(json.dumps(plan_doc, ensure_ascii=False), encoding="utf-8")
        conflict_hash = hashlib.sha256(conflict_plan.read_bytes()).hexdigest()
        conflict_profile_path = conflict / "project.json"
        conflict_profile = json.loads(conflict_profile_path.read_text(encoding="utf-8"))
        conflict_profile.update({
            "plan_file": str(conflict_plan.resolve()),
            "plan_sha256": conflict_hash,
            "storey_height_mm": 3300,
            "storey_height_source": "user",
            "storey_height_status": "pending",
        })
        conflict_profile_path.write_text(json.dumps(conflict_profile, ensure_ascii=False), encoding="utf-8")
        write_codecheck(conflict, height=3300, status="pending")
        write_quantity(conflict, height=3300, status="pending")
        write_media(conflict)
        write_deck(conflict)
        make_deck(conflict)
        pending = pstat.inspect(conflict, None, None)
        check("层高待核时不得判定可交付", pending["nextStage"], 2)
        check("层高待核提示确认层高", "层高待确认" in pending["nextHint"], True)
        check("层高待核参数标记 pending", pending["parameters"]["heightStatus"], "pending")

        # 跨项目平面图/平面 JSON/建筑 JSON 不得混入汇报
        cross = folder / "cross"
        cross_plan, _ = bind_project(cross, room_name="别的房间")
        cross_image = cross / "codecheck.png"
        write_codecheck(cross, image=cross_image)
        other_plan_doc = json.loads(cross_plan.read_text(encoding="utf-8"))
        (cross / "building.json").write_text(json.dumps({
            "schema": "design-agent/building@1",
            "floors": [{"level": 1, "plan": other_plan_doc}],
        }, ensure_ascii=False), encoding="utf-8")
        bind_project(versioned, room_name="房间")
        current_image = versioned / "codecheck.png"
        write_codecheck(versioned, image=current_image)
        write_quantity(versioned)
        write_media(versioned)
        write_deck(versioned, plan_image=str(cross_image.resolve()))
        make_deck(versioned)
        bad_image = pstat.inspect(versioned, None, None)
        check("deck 引用别的平面标注图不得通过", bad_image["nextStage"], 7)
        check("plan_image 绑定错误提示", "plan_image" in bad_image["nextHint"], True)

        write_deck(versioned, plan_image=str(current_image.resolve()))
        make_deck(versioned)
        check("当前平面标注图可通过", pstat.inspect(versioned, None, None)["nextStage"], None)

        write_deck(versioned, plan_json=str(cross_plan.resolve()))
        make_deck(versioned)
        bad_plan = pstat.inspect(versioned, None, None)
        check("deck 引用别的平面 JSON 不得通过", bad_plan["nextStage"], 7)
        check("plan_json 绑定错误提示", "plan_json" in bad_plan["nextHint"], True)

        write_deck(versioned, building_json=str((cross / "building.json").resolve()))
        make_deck(versioned)
        bad_building = pstat.inspect(versioned, None, None)
        check("deck 引用别的项目建筑 JSON 不得通过", bad_building["nextStage"], 7)
        check("building_json 绑定错误提示", "building_json" in bad_building["nextHint"], True)

        # 同一平面几何但整楼模型层高来自旧版本，也不得通过
        def write_building(name, floor_height, move_wall=None):
            doc = json.loads((versioned / "plan.json").read_text(encoding="utf-8"))
            doc["storey"] = {"height": floor_height, "height_source": "explicit", "height_status": "confirmed"}
            if move_wall is not None:
                doc["walls"][0]["start"] = [move_wall, doc["walls"][0]["start"][1]]
            (versioned / name).write_text(json.dumps({
                "schema": "design-agent/building@1",
                "floors": [{"level": 1, "height": floor_height, "elevation": 0, "plan": doc}],
            }, ensure_ascii=False), encoding="utf-8")
            return str((versioned / name).resolve())

        write_deck(versioned, building_json=write_building("building-wrong-height.json", 4800))
        make_deck(versioned)
        wrong_building_height = pstat.inspect(versioned, None, None)
        check("整楼模型层高与当前平面不一致不得通过", wrong_building_height["nextStage"], 7)
        check("building_json 层高错误提示", "building_json" in wrong_building_height["nextHint"], True)

        write_deck(versioned, building_json=write_building("building-ok.json", 3000))
        make_deck(versioned)
        check("整楼模型层高一致可通过", pstat.inspect(versioned, None, None)["nextStage"], None)

        building_path = versioned / "building-ok.json"
        building = json.loads(building_path.read_text(encoding="utf-8"))
        floor_plan = building["floors"][0]["plan"]
        floor_plan["walls"][0]["height"] = 1234
        building_path.write_text(json.dumps(building), encoding="utf-8")
        make_deck(versioned)
        check("只改一面墙高度也应拦截", pstat.inspect(versioned, None, None)["nextStage"], 7)
        original = json.loads((versioned / "plan.json").read_text(encoding="utf-8"))
        original["walls"][0]["height"] = 1234
        check("原图合法矮墙可通过", pstat._building_matches_plan(building_path, original), True)
        del floor_plan["walls"][0]["height"]
        for point in ([w[k] for w in floor_plan["walls"] for k in ("start", "end")]
                      + floor_plan["rooms"][0]["polygon"]):
            point[0] += 1800
            point[1] -= 700
        building_path.write_text(json.dumps(building), encoding="utf-8")
        make_deck(versioned)
        check("整体平移与继承楼层高度可通过", pstat.inspect(versioned, None, None)["nextStage"], None)
        check("矮墙丢失自身高度应拦截", pstat._building_matches_plan(building_path, original), False)

        write_deck(versioned, building_json=write_building("building-moved-wall.json", 3000, move_wall=1275))
        make_deck(versioned)
        moved_wall = pstat.inspect(versioned, None, None)
        check("整楼模型墙体起点移动不得通过", moved_wall["nextStage"], 7)
        check("building_json 几何错误提示", "building_json" in moved_wall["nextHint"], True)


def test_plan_budget():
    section("限额设计：预算核对、替代项与缺价拦截")
    import plan_budget

    plan = bedroom_plan()
    prices = {
        "currency": "CNY",
        "items": [
            {"category": "地面", "code": "F01", "name": "木地板", "basis": "floor_area_all", "waste": 0, "price": 100}
        ],
        "fees": [],
    }
    over = plan_budget.check_budget(plan, prices, 1000, [
        {"id": "A1", "name": "强化复合地板", "code": "F01", "price": 80, "waste": 0, "impact": "脚感略降，耐磨满足家用"}
    ])
    check("超预算状态", over["status"], "over_budget")
    check("不宣称满足预算", over["satisfied"], False)
    check("总价 12㎡×100", over["total"], 1200.0)
    check("超预算金额", over["gap"], 200.0)
    check("推荐替代项覆盖差额", over["remaining_gap"], 0.0)
    check("替代项节省金额", over["recommended"][0]["saving"], 240.0)
    check("替代项带影响说明", "耐磨" in over["recommended"][0]["impact"], True)

    ok = plan_budget.check_budget(plan, prices, 1300)
    check("预算充足状态", ok["status"], "satisfied")
    check("预算充足 satisfied", ok["satisfied"], True)

    zero_price = {"items": [{"code": "F01", "name": "木地板", "basis": "floor_area_all", "price": 0}]}
    incomplete = plan_budget.check_budget(plan, zero_price, 999999)
    check("零价报价不完整", incomplete["status"], "incomplete")
    check("缺价不得宣称满足预算", incomplete["satisfied"], False)
    check("缺价提示不能判定", "不能判定满足预算" in incomplete["message"], True)
    check("列出待补单价", "木地板" in incomplete["unpriced"], True)

    no_prices = plan_budget.check_budget(plan, None, 1000)
    check("缺单价表状态", no_prices["status"], "incomplete")
    check("缺单价表不满足预算", no_prices["satisfied"], False)

    no_budget = plan_budget.check_budget(plan, prices, None)
    check("未给预算不判定", no_budget["status"], "no_budget")
    text = plan_budget.format_text(over)
    check("文本含推荐替代项", "推荐替代项" in text and "强化复合地板" in text, True)

    # 同一清单行的两个互斥替代项只能选一个，不能把两笔节省额叠加
    exclusive = plan_budget.check_budget(plan, prices, 900, [
        {"id": "A1", "name": "强化复合地板", "code": "F01", "price": 80, "waste": 0},
        {"id": "A2", "name": "SPC 锁扣地板", "code": "F01", "price": 85, "waste": 0},
    ])
    check("互斥替代只推荐一项", [item["id"] for item in exclusive["recommended"]], ["A1"])
    check("互斥替代按最终清单重算总价", exclusive["projected_total"], 960.0)
    check("互斥替代不误报压回预算", exclusive["remaining_gap"], 60.0)
    check("互斥替代提示仍差 60", "仍差 60" in exclusive["message"] and "可压回预算内" not in exclusive["message"], True)
    check("替代项带报价行唯一标识", exclusive["alternatives"][0]["target"].get("line_index"), 0)

    # 费用按最终直接费重算，不能直接用旧总价逐项扣节省额
    with_fees = {
        "currency": "CNY",
        "items": [{"category": "地面", "code": "F01", "name": "木地板", "basis": "floor_area_all", "waste": 0, "price": 100}],
        "fees": [{"name": "管理费", "rate": 0.1}],
    }
    fee_report = plan_budget.check_budget(plan, with_fees, 1000, [
        {"id": "A1", "name": "强化复合地板", "code": "F01", "price": 80, "waste": 0},
    ])
    check("含费率时按最终清单重算", fee_report["projected_total"], 1056.0)
    check("含费率时剩余差额准确", fee_report["remaining_gap"], 56.0)
    check("含费率时仍超预算提示准确", "仍差 56" in fee_report["message"], True)

    # 零价替代不能触发“可压回预算内”的结论，需确认有效单价
    zero_alt = plan_budget.check_budget(plan, prices, 900, [
        {"id": "Z1", "name": "免费升级地板", "code": "F01", "price": 0, "waste": 0},
    ])
    check("零价替代不可直接推荐", zero_alt["recommended"], [])
    check("零价替代标记需确认", (zero_alt["alternatives"][0]["applicable"], zero_alt["alternatives"][0].get("requires_confirmation")), (False, True))
    check("零价替代不宣称压回预算", "可压回预算内" not in zero_alt["message"], True)
    check("零价替代保留原差额", zero_alt["remaining_gap"], 300.0)

    # 替代项展示名不能当匹配目标；显式 code 必须匹配到正确报价行
    two_line_prices = {
        "currency": "CNY",
        "items": [
            {"category": "成品保护", "code": "F02", "name": "木地板保护", "basis": "lump_sum", "qty": 1, "waste": 0, "price": 360},
            {"category": "地面", "code": "F01", "name": "木地板", "basis": "floor_area_all", "waste": 0, "price": 110},
        ],
        "fees": [],
    }
    matched = plan_budget.check_budget(plan, two_line_prices, 1500, [
        {"id": "A1", "name": "木地板", "code": "F01", "price": 80, "waste": 0},
    ])
    rec = matched["recommended"][0]
    check("替代项按显式 code 匹配正确报价行", (rec["target"]["code"], rec["target"]["old_amount"]), ("F01", 1320.0))
    check("替代项匹配正确后重算新金额", rec["new_amount"], 960.0)
    check("替代项匹配正确后预计总价", matched["projected_total"], 1320.0)
    conflict_alt = plan_budget.evaluate_alternatives(
        {"lines": [
            {"code": "F02", "name": "木地板保护", "basis": "lump_sum", "qty": 1, "waste": 0, "price": 360, "amount": 360},
            {"code": "F01", "name": "木地板", "basis": "floor_area_all", "qty": 12, "waste": 0, "price": 110, "amount": 1320},
        ]},
        [{"id": "A2", "name": "木地板改地砖", "applies_to": {"code": "F02", "basis": "floor_area_all"}, "price": 80, "waste": 0}],
    )
    check("显式条件冲突不匹配其他报价行", conflict_alt[0]["applicable"], False)


def test_plan_schemes():
    section("多方案自动生成与评估：硬约束、排序、取舍与淘汰原因")
    import plan_schemes

    base = bedroom_plan()
    base["rooms"] = [
        {"id": "R1", "name": "主卧", "area_m2": 12.0, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]},
        {"id": "R2", "name": "书房", "area_m2": 0.0, "polygon": [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]},
    ]
    brief = {
        "schema": "design-agent/scheme-brief@1",
        "name": "主卧方案比选",
        "constraints": {
            "min_area_m2": 10, "max_area_m2": 20,
            "required_functions": ["卧室"], "min_rooms": 1,
            "storey_height_mm": 2800, "budget_max": 2000,
        },
        "objectives": {"area_fit": 0.3, "cost": 0.4, "function_match": 0.2, "room_count": 0.1},
        "variants": [
            {"id": "A", "name": "标准卧室", "overrides": {"room_functions": {"R1": "卧室"}}},
            {"id": "B", "name": "改成书房", "overrides": {"room_functions": {"R1": "书房", "R2": "书房"}}},
            {"id": "C", "name": "压缩层高", "overrides": {"room_functions": {"R1": "卧室"}, "storey_height_mm": 2400}},
        ],
        "prices": {
            "currency": "CNY",
            "items": [{"category": "地面", "code": "F01", "name": "木地板", "basis": "floor_area_all", "price": 100}],
        },
    }
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp) / "schemes"
        report = plan_schemes.evaluate(brief, base, Path(tmp), out_dir=str(out_dir))
        check("评估成功", report["ok"], True)
        check("自动生成三套候选", len(report["generated"]), 3)
        check("候选文件已落盘", all(Path(path).is_file() for path in report["generated"]), True)
        check("通过硬约束的方案", report["ranking"], ["A"])
        check("推荐方案", report["recommended"], "A")
        eliminated = {item["id"]: item["reasons"] for item in report["eliminated"]}
        check("缺少必需功能被淘汰", any("缺少必需功能" in reason for reason in eliminated.get("B", [])), True)
        check("层高不符被淘汰", any("层高" in reason for reason in eliminated.get("C", [])), True)
        candidate = next(item for item in report["candidates"] if item["id"] == "A")
        check("候选带成本", candidate["cost"], 1300.0)
        check("候选带评分", candidate["score"] > 0, True)
        check("候选带取舍说明", len(candidate["tradeoffs"]) > 0, True)
        text = plan_schemes.format_text(report)
        check("文本含淘汰原因", "淘汰方案及原因" in text and "缺少必需功能" in text, True)

        # 缺价时预算上限不得通过
        broken = json.loads(json.dumps(brief))
        broken["prices"] = {"items": [{"code": "F01", "name": "木地板", "basis": "floor_area_all", "price": 0}]}
        broken_report = plan_schemes.evaluate(broken, base, Path(tmp), out_dir=str(out_dir))
        check("缺价时预算硬约束淘汰", broken_report["ranking"], [])
        reasons = broken_report["eliminated"][0]["reasons"]
        check("淘汰原因说明报价不完整", any("报价不完整" in reason for reason in reasons), True)

    # 层高变体必须同步通高墙并保留独立矮墙，再重算工程量与成本
    tall_base = bedroom_plan()
    tall_base["openings"] = []
    tall_base["storey"] = {"height": 3000}
    for wall in tall_base["walls"]:
        wall["height"] = 3000
    tall_base["walls"].append(
        {"id": "W5", "start": [1000, 1000], "end": [2000, 1000], "thickness": 200, "height": 1200}
    )
    tall_prices = {
        "currency": "CNY",
        "items": [{"category": "墙体", "code": "W01", "name": "砌体墙", "basis": "wall_volume", "price": 500}],
    }
    tall_brief = {
        "schema": "design-agent/scheme-brief@1",
        "name": "层高变体",
        "constraints": {"storey_height_mm": 3900},
        "variants": [{"id": "V", "name": "层高 3.9m", "overrides": {"storey_height_mm": 3900}}],
        "prices": tall_prices,
    }
    expected_plan = plan_schemes._apply_overrides(tall_base, {"storey_height_mm": 3900})
    expected_volume = pq.compute(expected_plan)["quantities"]["wall_volume"]
    expected_cost = pq.price(pq.compute(expected_plan), tall_prices)["total"]
    with tempfile.TemporaryDirectory() as tmp:
        tall_report = plan_schemes.evaluate(tall_brief, tall_base, Path(tmp), out_dir=str(Path(tmp) / "tall"))
        check("层高变体通过层高约束", tall_report["ranking"], ["V"])
        generated_plan = json.loads(Path(tall_report["generated"][0]).read_text(encoding="utf-8"))
        heights = {wall["id"]: wall["height"] for wall in generated_plan["walls"]}
        check("通高墙随层高变体更新", [heights[key] for key in ("W1", "W2", "W3", "W4")], [3900, 3900, 3900, 3900])
        check("独立矮墙保持原高", heights.get("W5"), 1200)
        check("层高变体工程量同步重算", pq.compute(generated_plan)["quantities"]["wall_volume"], expected_volume)
        full_only = json.loads(json.dumps(generated_plan))
        full_only["walls"] = [wall for wall in full_only["walls"] if wall["id"] != "W5"]
        check("四面通高墙体积按 3.9m 计算", round(pq.compute(full_only)["quantities"]["wall_volume"], 2), 10.92)
        candidate_v = next(item for item in tall_report["candidates"] if item["id"] == "V")
        check("层高变体成本按新工程量重算", candidate_v["cost"], expected_cost)


def test_clash_check():
    section("跨专业碰撞检查：梁/风管、管线/洞口、坐标视图与复检差异")
    import clash_check

    def model(duct_y=100, extra_opening=False):
        components = [
            {"id": "B-101", "discipline": "structure", "kind": "beam", "level": "1F",
             "box": {"min_x": 0, "min_y": 0, "min_z": 2400, "max_x": 6000, "max_y": 300, "max_z": 2900}},
            {"id": "D-201", "discipline": "hvac", "kind": "duct", "level": "1F",
             "box": {"min_x": 1000, "min_y": duct_y, "min_z": 2500, "max_x": 3000, "max_y": duct_y + 300, "max_z": 2800}},
            {"id": "P-301", "discipline": "plumbing", "kind": "pipe", "level": "1F",
             "start": [1000, 1000, 2600], "end": [5000, 1000, 2600], "diameter": 100},
            {"id": "O-401", "discipline": "architecture", "kind": "opening", "level": "1F",
             "box": {"min_x": 3000, "min_y": 900, "min_z": 2500, "max_x": 3800, "max_y": 1200, "max_z": 2800}},
        ]
        if extra_opening:
            components.append({
                "id": "O-402", "discipline": "architecture", "kind": "opening", "level": "1F",
                "box": {"min_x": 4200, "min_y": 900, "min_z": 2500, "max_x": 4600, "max_y": 1200, "max_z": 2800},
            })
        return {"schema": "design-agent/clash-model@1", "levels": [{"id": "1F", "elevation_mm": 0}], "components": components}

    report = clash_check.check_model(model())
    check("检出两处碰撞", report["summary"]["total"], 2)
    beam = next(issue for issue in report["issues"] if issue["pair"] == "beam/duct")
    check("梁风管构件编号", beam["components"], ["B-101", "D-201"])
    check("冲突楼层", beam["level"], "1F")
    check("冲突坐标中心", beam["location"]["x"], 2000.0)
    check("冲突视图含楼层与中心", beam["view"]["level"], "1F")
    check("冲突视图中心 Z", beam["view"]["center"][2], 2650.0)
    check("重叠体积", beam["overlap_m3"], 0.12)
    pipe = next(issue for issue in report["issues"] if issue["pair"] == "opening/pipe")
    check("管线洞口构件编号", pipe["components"], ["P-301", "O-401"])
    check("管线冲突视图标签", "P-301" in pipe["view"]["label"], True)

    moved = clash_check.check_model(model(duct_y=2000))
    diff = clash_check.recheck(moved, report)["diff"]
    check("复检已消除梁风管", [issue["components"] for issue in diff["resolved"]], [["B-101", "D-201"]])
    check("复检仍存在管线洞口", len(diff["existing"]), 1)
    check("复检无新增", len(diff["new"]), 0)

    more = clash_check.recheck(clash_check.check_model(model(duct_y=100, extra_opening=True)), moved)["diff"]
    check("复检识别新增碰撞", sorted(issue["pair"] for issue in more["new"]), ["beam/duct", "opening/pipe"])
    check("复检保留仍存在碰撞", len(more["existing"]), 1)

    # 宿主 geometry_lint 导出的 components 可直接作为碰撞模型复检（discipline 自动补齐）
    lint_report = {
        "schema": "design-agent/geometry-lint@1",
        "components": [
            {"id": "B-101", "kind": "beam", "level": "1F", "box": model()["components"][0]["box"]},
            {"id": "D-201", "kind": "duct", "level": "1F", "box": model()["components"][1]["box"]},
        ],
    }
    from_lint = clash_check.check_model(lint_report)
    check("geometry_lint 构件可直接碰撞检查", from_lint["summary"]["total"], 1)
    check("缺少 discipline 时自动补齐", from_lint["issues"][0]["component_details"][0]["discipline"], "structure")

    # 机电碰撞三维白模：构件带碰撞记录与复检状态，供 3D 点击回查
    import struct
    import clash_export_glb

    with tempfile.TemporaryDirectory() as td:
        glb_path = Path(td) / "clash.glb"
        glb_result = clash_export_glb.export_clash_model_to_glb(model(), report, glb_path)
        raw = glb_path.read_bytes()
        check("碰撞 GLB 文件头为合法 glTF 2.0", raw[:4], b"glTF")
        json_len = struct.unpack_from("<I", raw, 12)[0]
        doc = json.loads(raw[20:20 + json_len])
        meta = doc.get("extras", {}).get("designAgent", {})
        objects = meta.get("objects", [])
        check("碰撞 GLB 导出全部 MEP 构件", sorted(obj["id"] for obj in objects), ["B-101", "D-201", "O-401", "P-301"])
        check("碰撞 GLB 标记模型类型", meta.get("modelKind"), "mep-clash")
        beam_obj = next(obj for obj in objects if obj["id"] == "B-101")
        check("构件记录为 mep 类型", beam_obj["kind"], "mep")
        check(
            "构件带类别/专业/楼层",
            (beam_obj.get("mep_kind"), beam_obj.get("discipline"), beam_obj.get("level")),
            ("beam", "structure", "1F"),
        )
        check(
            "梁构件碰撞记录含对方编号与视图",
            any(item["other"]["id"] == "D-201" and item["view"]["level"] == "1F" for item in beam_obj["clashes"]),
            True,
        )
        duct_obj = next(obj for obj in objects if obj["id"] == "D-201")
        check("风管构件同样记录碰撞", len(duct_obj["clashes"]), 1)
        mesh_names = {mesh["name"] for mesh in doc.get("meshes", [])}
        check("碰撞 GLB 按机电类别使用独立材质", {"DA_Beam", "DA_Duct", "DA_Pipe", "DA_MepOpening"} <= mesh_names, True)
        check("GLB 导出统计构件与碰撞数", (glb_result["component_count"], glb_result["clash_count"]), (4, 2))

        moved_report = clash_check.recheck(moved, report)
        moved_glb = Path(td) / "clash-moved.glb"
        clash_export_glb.export_clash_model_to_glb(model(duct_y=2000), moved_report, moved_glb)
        raw_moved = moved_glb.read_bytes()
        moved_json_len = struct.unpack_from("<I", raw_moved, 12)[0]
        moved_doc = json.loads(raw_moved[20:20 + moved_json_len])
        moved_beam = next(obj for obj in moved_doc["extras"]["designAgent"]["objects"] if obj["id"] == "B-101")
        check("复检已消除碰撞在 GLB 中标为 resolved", any(item.get("diff_status") == "resolved" for item in moved_beam["clashes"]), True)
        moved_pipe = next(obj for obj in moved_doc["extras"]["designAgent"]["objects"] if obj["id"] == "P-301")
        check("复检仍存在碰撞在 GLB 中标为 existing", any(item.get("diff_status") == "existing" for item in moved_pipe["clashes"]), True)


    # 复检范围与几何校验：缺失构件/漏导/空列表不能把旧碰撞判为已消除
    def beam_duct(duct_y=100):
        return {
            "schema": "design-agent/clash-model@1",
            "levels": [{"id": "1F", "elevation_mm": 0}],
            "components": [
                {"id": "B-101", "discipline": "structure", "kind": "beam", "level": "1F",
                 "box": {"min_x": 0, "min_y": 0, "min_z": 2400, "max_x": 6000, "max_y": 300, "max_z": 2900}},
                {"id": "D-201", "discipline": "hvac", "kind": "duct", "level": "1F",
                 "box": {"min_x": 1000, "min_y": duct_y, "min_z": 2500, "max_x": 3000, "max_y": duct_y + 300, "max_z": 2800}},
            ],
        }

    bd_prev = clash_check.check_model(beam_duct())

    no_box = beam_duct()
    del no_box["components"][1]["box"]
    no_box_report = clash_check.check_model(no_box)
    check("缺少包围盒构件被标记不完整", any(item["id"] == "D-201" for item in no_box_report["incomplete_components"]), True)
    check("缺少包围盒时检查不通过", no_box_report["ok"], False)
    no_box_recheck = clash_check.recheck(no_box_report, bd_prev)
    check("移除包围盒不得判为已消除", no_box_recheck["diff"]["resolved"], [])
    check("移除包围盒标记无法复核", len(no_box_recheck["diff"]["unverified"]), 1)
    check("无法复核原因指明几何", "几何" in no_box_recheck["diff"]["unverified"][0]["unverified_reason"], True)
    check("无法复核不返回 ok", no_box_recheck["ok"], False)

    missing = beam_duct()
    missing["components"] = [missing["components"][0]]
    missing_report = clash_check.check_model(missing)
    missing_recheck = clash_check.recheck(missing_report, bd_prev)
    check("漏导风管不得判为已消除", missing_recheck["diff"]["resolved"], [])
    check("漏导风管标记无法复核", len(missing_recheck["diff"]["unverified"]), 1)
    check("漏导风管原因说明缺删除记录", "删除记录" in missing_recheck["diff"]["unverified"][0]["unverified_reason"], True)
    check("漏导风管不返回 ok", missing_recheck["ok"], False)

    empty_report = clash_check.check_model({"schema": "design-agent/clash-model@1", "components": []})
    empty_recheck = clash_check.recheck(empty_report, bd_prev)
    check("空构件列表不得判为已消除", empty_recheck["diff"]["resolved"], [])
    check("空构件列表标记无法复核", len(empty_recheck["diff"]["unverified"]), 1)
    check("空构件列表不返回 ok", empty_recheck["ok"], False)

    deleted = beam_duct()
    deleted["components"] = [deleted["components"][0]]
    deleted["deleted_components"] = [{"id": "D-201", "reason": "风管改道取消"}]
    deleted_report = clash_check.check_model(deleted)
    check("模型记录删除构件", deleted_report["deleted_components"], ["D-201"])
    deleted_recheck = clash_check.recheck(deleted_report, bd_prev)
    check("有明确删除记录才关闭旧碰撞", [item["components"] for item in deleted_recheck["diff"]["resolved"]], [["B-101", "D-201"]])
    check("明确删除不残留无法复核", deleted_recheck["diff"]["unverified"], [])
    check("明确删除后复检通过", deleted_recheck["ok"], True)

    narrow_rules = clash_check.check_model(beam_duct(duct_y=2000), rules=["pipe:opening"])
    narrow_recheck = clash_check.recheck(narrow_rules, bd_prev)
    check("规则未覆盖不得判为已消除", narrow_recheck["diff"]["resolved"], [])
    check("规则未覆盖标记无法复核", len(narrow_recheck["diff"]["unverified"]), 1)

    # 连续两轮漏导构件：上一轮无法复核必须带入下一轮，不能第二轮误返回通过
    first_missing = clash_check.recheck(missing_report, bd_prev)
    check("第一轮漏导标记无法复核", len(first_missing["diff"]["unverified"]), 1)
    second_missing = clash_check.recheck(clash_check.check_model(missing), first_missing)
    check("连续第二轮漏导仍标记无法复核", len(second_missing["diff"]["unverified"]), 1)
    check("连续第二轮漏导不得判为已消除", second_missing["diff"]["resolved"], [])
    check("连续第二轮漏导不返回 ok", second_missing["ok"], False)
    recovered = clash_check.recheck(clash_check.check_model(beam_duct(duct_y=2000)), second_missing)
    check("恢复构件几何后旧碰撞才关闭", len(recovered["diff"]["resolved"]), 1)
    check("恢复构件几何后不再无法复核", recovered["diff"]["unverified"], [])
    check("恢复构件几何后复检通过", recovered["ok"], True)


    # 阈值变化：每条旧碰撞保留检出阈值，连续复检不能因上一轮报告阈值被覆盖而误判已消除
    threshold_initial = clash_check.check_model(beam_duct(), min_volume_mm3=1.0)
    high_min = 200_000_000.0
    threshold_high = clash_check.check_model(beam_duct(), min_volume_mm3=high_min)
    first_high = clash_check.recheck(threshold_high, threshold_initial)
    check("阈值提高首轮标记无法复核", len(first_high["diff"]["unverified"]), 1)
    check("阈值提高首轮不得判为已消除", first_high["diff"]["resolved"], [])
    check("阈值提高首轮不返回 ok", first_high["ok"], False)
    second_high = clash_check.recheck(
        clash_check.check_model(beam_duct(), min_volume_mm3=high_min), first_high
    )
    check("连续复检阈值仍高不得判为已消除", second_high["diff"]["resolved"], [])
    check("连续复检阈值仍高保持无法复核", len(second_high["diff"]["unverified"]), 1)
    check("连续复检阈值仍高不返回 ok", second_high["ok"], False)
    check("连续复检保留原检出阈值", second_high["diff"]["unverified"][0].get("detected_min_volume_mm3"), 1.0)
    restored_threshold = clash_check.recheck(
        clash_check.check_model(beam_duct(duct_y=2000), min_volume_mm3=1.0), second_high
    )
    check("恢复原阈值且构件确实分离才关闭旧碰撞", len(restored_threshold["diff"]["resolved"]), 1)
    check("恢复原阈值后不再无法复核", restored_threshold["diff"]["unverified"], [])
    check("恢复原阈值且分离后复检通过", restored_threshold["ok"], True)


def test_client_feedback():
    section("客户意见整改：来源解析、定位、重复合并、互斥要求与前后对照")
    import client_feedback

    plan = {
        "schema": "design-agent/plan@1",
        "rooms": [
            {"id": "R1", "name": "客厅", "area_m2": 24.0, "polygon": [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]},
            {"id": "R2", "name": "主卧", "area_m2": 14.0, "polygon": [[6000, 0], [10000, 0], [10000, 3500], [6000, 3500]]},
        ],
    }
    items = [
        {"source": "chat_screenshot", "text": "[客厅] 把沙发背景墙换成木饰面", "file": "chat.png"},
        {"source": "chat", "text": "客厅：把沙发背景墙换成木饰面", "file": "chat2.png"},
        {"source": "minutes", "text": "主卧：保留衣柜"},
        {"source": "minutes", "text": "主卧：拆除衣柜"},
        {"source": "pdf_annotation", "text": "厨房门改为推拉门", "page": 4, "rect": [100, 120, 300, 180]},
    ]
    ledger = client_feedback.build_ledger(items, plan)
    check("原始意见数", ledger["summary"]["total_raw"], 5)
    check("重复意见合并后条数", ledger["summary"]["total_items"], 4)
    check("合并重复数量", ledger["summary"]["merged_duplicates"], 1)
    check("互斥要求组数", ledger["summary"]["conflicts"], 1)
    check("可定位意见数", ledger["summary"]["locatable"], 3)
    living = next(item for item in ledger["items"] if "木饰面" in item["raw_text"])
    check("客厅定位到房间", living["location"]["room_name"], "客厅")
    check("客厅定位坐标", living["location"]["center_mm"], [3000.0, 2000.0])
    check("重复来源被合并记录", len(living["merged_from"]), 1)
    conflict = ledger["conflicts"][0]
    check("互斥要求涉及衣柜", conflict["target"], "衣柜")
    check("互斥原因为保留与删除", "保留" in conflict["reason"] and "删除" in conflict["reason"], True)
    check("冲突双方均标记", len(conflict["items"]), 2)
    pdf = next(item for item in ledger["items"] if item["source"] == "pdf_annotation")
    check("PDF 批注保留页码", pdf["source_ref"]["page"], 4)
    check("PDF 批注保留矩形", pdf["source_ref"]["rect"], [100, 120, 300, 180])
    check("未定位意见标记", pdf["locatable"], False)
    report = client_feedback.render_report(ledger)
    check("对照表含前后对照", "整改前后对照" in report and "| 编号 |" in report, True)
    check("对照表单列互斥要求", "互斥要求" in report and "需客户确认" in report, True)
    check("对照表含合并说明", "已合并的重复意见" in report, True)

    # PDF 批注直接提取：页码、矩形、类型与作者
    from pypdf import PdfWriter
    from pypdf.annotations import FreeText
    with tempfile.TemporaryDirectory() as tmp:
        pdf_path = Path(tmp) / "批注.pdf"
        writer = PdfWriter()
        writer.add_blank_page(width=400, height=300)
        writer.add_annotation(
            page_number=0,
            annotation=FreeText(text="主卧：拆除衣柜", rect=(10, 20, 200, 60), font="Arial"),
        )
        with open(pdf_path, "wb") as stream:
            writer.write(stream)
        annotations = client_feedback.extract_pdf_annotations(pdf_path)
        check("PDF 批注条数", len(annotations), 1)
        check("PDF 批注页码从 1 起", annotations[0]["page"], 1)
        check("PDF 批注类型", annotations[0]["annotation_type"], "FreeText")
        check("PDF 批注矩形", annotations[0]["rect"], [10.0, 20.0, 200.0, 60.0])
        pdf_ledger = client_feedback.build_ledger(annotations, plan)
        check("PDF 批注定位到房间", pdf_ledger["items"][0]["location"]["room_name"], "主卧")
        check("PDF 批注动作解析", pdf_ledger["items"][0]["action"], "remove")
        check("PDF 批注保留来源文件", pdf_ledger["items"][0]["source_ref"]["file"].endswith("批注.pdf"), True)


def test_project_delivery():
    section("项目自动交付中心：缺件、旧版报价错配、命名归档与交付目录")
    import hashlib
    from PIL import Image
    import project_delivery as pdel

    def quote_payload(price=100):
        total = round(8 * price, 2)
        return {
            "complete": True, "totalLabel": "合计", "currency": "CNY", "note": "",
            "lines": [{
                "category": "地面", "code": "F01", "name": "地砖铺贴", "spec": "600×600",
                "unit": "㎡", "basis": "floor_area_all", "basisLabel": "全部地面面积",
                "qty": 8, "waste": 0, "price": price, "amount": total, "gap": "",
            }],
            "subtotal": total, "fees": [], "total": total, "missing": [],
            "coverage": {"total": 1, "priced": 1, "unpriced": [], "lumpSum": 0, "inferredBasis": 0},
        }

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        report_dir = root / ".design-agent" / "report"
        report_dir.mkdir(parents=True)
        plan = {
            "schema": "design-agent/plan@1",
            "bounds": {"width": 4000, "depth": 3000},
            "storey": {"height": 3000, "height_source": "plan", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000},
            ],
            "rooms": [{"id": "R1", "name": "客厅", "area_m2": 8, "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]}],
        }
        plan_path = report_dir / "plan.json"
        plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        profile = {
            "schema": "design-agent/project@1", "name": "测试项目",
            "plan_file": str(plan_path.resolve()), "plan_sha256": plan_hash,
            "storey_height_mm": 3000, "storey_height_source": "plan", "storey_height_status": "confirmed",
        }
        (report_dir / "project.json").write_text(json.dumps(profile, ensure_ascii=False), encoding="utf-8")
        (report_dir / "codecheck.json").write_text(json.dumps({
            "plan": str(plan_path.resolve()), "planSha256": plan_hash,
            "storeyHeight": 3000, "heightStatus": "confirmed", "findings": [{"status": "pass"}],
        }, ensure_ascii=False), encoding="utf-8")
        quote = quote_payload()
        quantity = {
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path.resolve()), "planSha256": plan_hash},
            "parameters": {"storey_height": 3000, "storey_height_status": "confirmed"},
            "quantities": {"floor_area_all": 8},
            "quote": quote,
        }
        (report_dir / "quantity.json").write_text(json.dumps(quantity, ensure_ascii=False), encoding="utf-8")
        result_for_xlsx = {
            "rooms": [], "quantities": {"floor_area_all": 8}, "door_schedule": {}, "window_schedule": {},
            "assumptions": [], "parameters": {"storey_height": 3000, "storey_height_status": "confirmed", "storey_height_source": "plan"},
        }
        pq.write_xlsx(report_dir / "quote.xlsx", str(plan_path), result_for_xlsx, quote)
        Image.new("RGB", (5, 5)).save(report_dir / "moodboard.png")
        (report_dir / "renders").mkdir()
        Image.new("RGB", (5, 5)).save(report_dir / "renders" / "客厅.png")
        import build_web_report
        (report_dir / "deck.json").write_text(json.dumps({
            "title": "测试", "project_profile": str((report_dir / "project.json").resolve()),
            "quantity_json": str((report_dir / "quantity.json").resolve()),
        }, ensure_ascii=False), encoding="utf-8")
        build_web_report.build_html(report_dir / "deck.json", out_override=str(report_dir / "方案汇报.html"))

        result = pdel.build_delivery(root, report_dir, with_quote=True, out_dir=root / "交付归档", name="测试项目")
        check("完整交付包可归档", result["ready"], True)
        check("交付目录已生成", bool(result["delivery_dir"] and (root / result["delivery_dir"]).is_dir()), True)
        check("交付清单已生成", bool(result["index_path"] and (root / result["index_path"]).is_file()), True)
        names = [item["delivery_name"] for item in result["files"]]
        check("自动命名报价单", any(name.startswith("测试项目_报价单_") and name.endswith(".xlsx") for name in names), True)
        check("自动命名效果图", any(name.startswith("测试项目_效果图_") for name in names), True)
        manifest = json.loads((root / result["manifest_path"]).read_text(encoding="utf-8"))
        check("交付清单 schema", manifest["schema"], "design-agent/delivery-manifest@1")
        index_text = (root / result["index_path"]).read_text(encoding="utf-8")
        check("交付目录含文件表", "交付文件" in index_text and "测试项目_报价单_" in index_text, True)

        # 旧版报价替换当前文件：必须指出错配文件与重建步骤，且不归档
        old_plan = root / "old.plan.json"
        old_plan.write_text(json.dumps({**plan, "storey": {"height": 2800, "height_source": "plan", "height_status": "confirmed"}}, ensure_ascii=False), encoding="utf-8")
        old_result = dict(result_for_xlsx)
        old_result["parameters"] = {"storey_height": 2800, "storey_height_status": "confirmed", "storey_height_source": "plan"}
        pq.write_xlsx(report_dir / "quote.xlsx", str(old_plan), old_result, quote)
        bad = pdel.build_delivery(root, report_dir, with_quote=True, out_dir=root / "交付归档", name="测试项目", dry_run=True)
        check("旧版报价导致不可交付", bad["ready"], False)
        mismatch = next((item for item in bad["mismatched"] if item["path"].endswith("quote.xlsx")), None)
        check("指出错配报价文件", mismatch is not None, True)
        check("错配原因指向旧版/版本过期", bool(mismatch and ("旧版" in mismatch["reason"] or "过期" in mismatch["reason"])), True)
        check("给出重建步骤", bool(mismatch and any("plan_quantity.py" in step for step in mismatch["rebuild_steps"])), True)
        check("错配时不写归档目录", len(list((root / "交付归档").glob("*_v2"))) == 0, True)

        # 缺件检查：空目录明确列出缺失阶段
        empty = pdel.build_delivery(root, root / "empty-report", dry_run=True)
        check("空目录缺件阻断", empty["ready"], False)
        check("列出缺失阶段", len(empty["missing"]) > 0, True)
        check("缺件给出下一步", bool(empty["next_steps"]), True)

        # 变更后 stale 旧成果未重算时不得归档
        (report_dir / "quote.xlsx").unlink()
        pq.write_xlsx(report_dir / "quote.xlsx", str(plan_path), result_for_xlsx, quote)
        manifest_dir = root / ".design-agent" / "versions" / "v_change"
        manifest_dir.mkdir(parents=True)
        stale_file = report_dir / "renders" / "客厅.png"
        (manifest_dir / "manifest.json").write_text(json.dumps({
            "schema": "design-agent/change-version@1", "version_id": "v_change",
            "created_at": "2099-01-01T00:00:00", "stale": [str(stale_file)],
        }, ensure_ascii=False), encoding="utf-8")
        stale_result = pdel.build_delivery(root, report_dir, with_quote=True, out_dir=root / "交付归档", dry_run=True)
        check("过期旧成果阻断交付", stale_result["ready"], False)
        check("列出过期旧成果", any(item["path"].endswith("客厅.png") for item in stale_result["stale"]), True)



def test_delivery_stale_versions():
    section("交付中心：过期清单按活动版本与内容哈希判定，回滚后重算")
    import hashlib
    import project_change
    import project_delivery as pdel

    def setup():
        tmp = tempfile.TemporaryDirectory()
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        report_dir = root / ".design-agent" / "report"
        plans_dir.mkdir(parents=True)
        report_dir.mkdir(parents=True)
        plan = {
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": 3000},
            "walls": [{"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000}],
            "openings": [], "rooms": [],
        }
        plan_path = plans_dir / "plan.plan.json"
        plan_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        plan_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        profile_path = root / ".design-agent" / "project.json"
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
            "plan_file": str(plan_path.resolve()),
            "plan_sha256": plan_hash,
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        quantity_path = report_dir / "quantity.json"
        quantity_path.write_text(json.dumps({
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path.resolve()), "planSha256": plan_hash},
            "parameters": {"storey_height": 3000, "storey_height_status": "confirmed"},
            "quantities": {"floor_area_all": 8},
        }, ensure_ascii=False), encoding="utf-8")
        return tmp, root, profile_path, plan_path, quantity_path

    # 1) 仅改 mtime 不能把过期清单归零；回滚后重新计算过期状态
    tmp, root, profile_path, plan_path, quantity_path = setup()
    try:
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_one")
        check("单次变更应用成功", applied["ok"], True)
        new_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        stale = pdel._stale_from_versions(root, plan_path, new_hash)
        check("变更后列出过期工程量", [item["path"] for item in stale], [".design-agent/report/quantity.json"])
        future = time.time() + 5
        os.utime(quantity_path, (future, future))
        mtime_only = pdel._stale_from_versions(root, plan_path, new_hash)
        check("仅修改时间不归零过期清单", len(mtime_only), 1)
        check("过期原因指明内容未变", "内容与变更时一致" in mtime_only[0]["reason"], True)
        rolled = project_change.rollback_change(root, "v_one")
        check("回滚成功", rolled["ok"], True)
        restored_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        after_rollback = pdel._stale_from_versions(root, plan_path, restored_hash)
        check("回滚后过期清单重算归零", after_rollback, [])
    finally:
        tmp.cleanup()

    # 2) 真正按当前平面重算后的成果不再判过期
    tmp, root, profile_path, plan_path, quantity_path = setup()
    try:
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_refresh")
        new_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        check("重算前仍过期", len(pdel._stale_from_versions(root, plan_path, new_hash)), 1)
        quantity_path.write_text(json.dumps({
            "schema": "design-agent/quantity@1",
            "source": {"plan": str(plan_path.resolve()), "planSha256": new_hash},
            "parameters": {"storey_height": 3900, "storey_height_status": "confirmed"},
            "quantities": {"floor_area_all": 8},
            "recomputed": True,
        }, ensure_ascii=False), encoding="utf-8")
        check("按当前平面重算后不再过期", pdel._stale_from_versions(root, plan_path, new_hash), [])
    finally:
        tmp.cleanup()

    # 3) 回滚旧版本时保留其他未撤销版本的影响
    tmp, root, profile_path, plan_path, quantity_path = setup()
    try:
        project_change.apply_change(root, profile_path, {"storey_height_mm": 3900}, version_id="v_first")
        project_change.apply_change(root, profile_path, {"storey_height_mm": 4200}, version_id="v_second")
        current_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        both = pdel._stale_from_versions(root, plan_path, current_hash)
        check("多活动版本只列一项过期", len(both), 1)
        check("过期归属最新活动版本", both[0]["version_id"], "v_second")
        rolled_first = project_change.rollback_change(root, "v_first")
        check("回滚旧版本不覆盖后续变更", json.loads(plan_path.read_text(encoding="utf-8"))["storey"]["height"], 4200)
        check("回滚结果记录跳过项", any(item.endswith("plan.plan.json") for item in rolled_first.get("skipped") or []), True)
        still = pdel._stale_from_versions(root, plan_path, current_hash)
        check("回滚旧版本后保留新版本过期影响", [(item["version_id"], item["path"]) for item in still],
              [("v_second", ".design-agent/report/quantity.json")])
        project_change.rollback_change(root, "v_second")
        final_hash = hashlib.sha256(plan_path.read_bytes()).hexdigest()
        check("全部撤销后过期清单归零", pdel._stale_from_versions(root, plan_path, final_hash), [])
    finally:
        tmp.cleanup()


def test_plan_evidence():
    section("构件证据台账：平面/门窗表/立面来源、定位与冲突")
    import plan_evidence

    plan = {
        "schema": "design-agent/plan@1",
        "source": {"file": "测试.dxf"},
        "storey": {"height": 2800, "height_source": "plan", "height_status": "confirmed"},
        "walls": [{"id": "W1", "start": [0, 0], "end": [10000, 0], "thickness": 200, "height": 2800}],
        "openings": [
            {"id": "O1", "type": "window", "code": "C1515", "wall": "W1", "offset": 1000,
             "width": 1500, "height": 1500, "sill": 900, "sill_source": "elevation", "height_source": "elevation",
             "elevation_source": "南立面.dxf", "elevation_frame": "frame-3", "elevation_frame_label": "南立面图",
             "elevation_title": "1-2 立面图"},
            {"id": "O2", "type": "door", "code": "M0921", "wall": "W1", "offset": 5000,
             "width": 900, "height": 2100, "sill": 0},
        ],
    }
    schedule_entries = [
        {"code": "C1515", "width": 1800, "height": 1500, "count": 1},
        {"code": "M0921", "width": 900, "height": 2100, "count": 1},
        {"code": "C1212", "width": 1200, "height": 1200, "count": 1},
    ]
    report = plan_evidence.build_evidence(plan, schedule_entries=schedule_entries, source="测试.dxf")
    check("证据台账 schema", report["schema"], "design-agent/component-evidence@1")
    check("构件数量", report["summary"]["components"], 2)
    check("已匹配构件数", report["summary"]["matched"], 1)
    check("冲突构件数", report["summary"]["conflicts"], 1)
    window = next(item for item in report["components"] if item["opening_id"] == "O1")
    check("构件编号含楼层", window["component_id"], "1/O1")
    check("定位到所在墙", window["location"]["wall"], "W1")
    check("定位沿墙范围", window["location"]["span_mm"], [1000, 2500])
    check("宽度冲突被记录", window["conflicts"][0]["field"], "width")
    check("冲突给出平面与门窗表值", (window["conflicts"][0]["plan"], window["conflicts"][0]["schedule"]), (1500, 1800))
    check("窗台来源为立面", window["values"]["sill"]["source"], "elevation")
    check("窗台来源列表含 elevation", window["values"]["sill"]["sources"], ["plan", "elevation"])
    check("高度来源列表含 elevation", window["values"]["height"]["sources"], ["plan", "schedule", "elevation"])
    kinds = [entry["kind"] for entry in window["sources"]]
    check("构件来源含平面/门窗表/立面", kinds, ["plan", "schedule", "elevation"])
    elev_source = next(entry for entry in window["sources"] if entry["kind"] == "elevation")
    check("立面来源记录文件/图幅/图名", (elev_source["file"], elev_source["frame"], elev_source["frame_label"], elev_source["title"]), ("南立面.dxf", "frame-3", "南立面图", "1-2 立面图"))
    check("漏项进入 issues", any(issue["kind"] == "missing_in_plan" and issue["code"] == "C1212" for issue in report["issues"]), True)
    check("存在冲突时 ok=False", report["ok"], False)
    check("尺寸冲突不重复计数", len([issue for issue in report["issues"] if issue["kind"] == "size_mismatch"]), 1)
    text = plan_evidence.format_text(report)
    check("文本含来源明细", "来源明细" in text and "窗台" in text, True)
    check("文本含冲突信息", "宽度冲突" in text, True)
    check("文本含立面来源文件与图幅", "立面来源：南立面.dxf" in text and "南立面图" in text, True)

    # 使用 plan 内嵌 opening_evidence（plan_extract 写入）时不传 source 也能还原来源
    embedded = json.loads(json.dumps(plan))
    embedded["opening_evidence"] = {
        "schema": "design-agent/opening-evidence@1",
        "evidence": [
            {"code": "C1515", "floor": "1", "opening_id": "O1", "sources": [
                {"kind": "plan", "width": 1500, "height": 1500, "sill": 900},
                {"kind": "schedule", "code": "C1515", "width": 1500, "height": 1500, "count": 1},
            ]},
        ],
        "issues": [],
    }
    embedded_report = plan_evidence.build_evidence(embedded)
    embedded_window = next(item for item in embedded_report["components"] if item["opening_id"] == "O1")
    check("内嵌证据还原门窗表来源", any(entry["kind"] == "schedule" for entry in embedded_window["sources"]), True)
    check("内嵌证据无冲突时 matched", embedded_window["status"], "matched")
    check("无门窗表来源的构件为 plan_only", next(item for item in embedded_report["components"] if item["opening_id"] == "O2")["status"], "plan_only")

    # 整楼：按楼层区分构件编号
    building = {
        "schema": "design-agent/building@1",
        "floors": [
            {"level": 1, "plan": plan},
            {"level": 2, "plan": {**plan, "openings": [dict(plan["openings"][0], id="O1")]}},
        ],
    }
    building_report = plan_evidence.build_evidence(building)
    ids = [item["component_id"] for item in building_report["components"]]
    check("整楼构件按楼层编号", ids, ["1/O1", "1/O2", "2/O1"])


def test_round9_height_stairs_columns():
    section("第九轮：层高变更同步楼梯/柱高规则统一、默认层高待确认、标高冲突拦截与回滚保护")
    import copy
    import plan_building
    import plan_elevation as pe
    import plan_glb_verify as gv
    import plan_model_pipeline as pmp
    import plan_revise as pvr
    import plan_storey
    import plan_vertical
    import project_change

    def make_stair(height=2800, far=5600):
        stair, _warnings = plan_vertical.layout_stair("y", 0, 2400, 0, far, 1, 280, height, sid="S1")
        return json.loads(json.dumps(stair))

    def stair_plan(height=2800, storey_status="pending", storey_source="default"):
        corners = [[0, 0], [2400, 0], [2400, 5600], [0, 5600]]
        return {
            "schema": "design-agent/plan@1", "level": 1,
            "storey": {"height": height, "height_source": storey_source, "height_status": storey_status},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": height} for i, pt in enumerate(corners)],
            "columns": [
                {"id": "C1", "center": [300, 300], "width": 200, "depth": 200, "height": height, "height_source": "storey"},
                {"id": "C2", "center": [600, 300], "width": 200, "depth": 200, "height": height, "height_source": "manual"},
                {"id": "C3", "center": [900, 300], "width": 200, "depth": 200, "height": 1500, "height_source": "storey"},
                {"id": "C4", "center": [1200, 300], "width": 200, "depth": 200, "height": 1500},
                {"id": "C5", "center": [1500, 300], "width": 200, "depth": 200, "height": height},
                {"id": "C6", "center": [1800, 300], "width": 200, "depth": 200, "height": 1500, "height_source": "unknown"},
            ],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": corners}],
            "stairs": [make_stair(height)],
            "openings": [],
        }

    # 1. 立面校准入口与变更工具共用柱高来源/冲突规则，并同步重排楼梯
    plan = stair_plan(2800, "confirmed", "user")
    warnings = []
    pe.update_plan_storey_height(plan, 3000, warnings, source="user", status="confirmed")
    cols = {column["id"]: column for column in plan["columns"]}
    check("柱高统一：自动柱随层高同步", (cols["C1"]["height"], cols["C5"]["height"], cols["C5"].get("height_source")), (3000, 3000, "storey"))
    check("柱高统一：显式来源柱保留", (cols["C2"]["height"], cols["C2"].get("height_source")), (2800, "manual"))
    check("柱高统一：标 storey 但异高柱保留并提示", (cols["C3"]["height"], any("柱 C3" in item and "请核实" in item for item in warnings)), (1500, True))
    check("柱高统一：无来源异高柱保留并提示", (cols["C4"]["height"], any("柱 C4" in item for item in warnings)), (1500, True))
    check("柱高统一：未知来源异高柱保留并提示", (cols["C6"]["height"], any("柱 C6" in item for item in warnings)), (1500, True))
    stair = plan["stairs"][0]
    last_top = max(step["z1"] for flight in stair["flights"] for step in flight["steps"])
    check("层高调整重排楼梯踏步", (stair["risers"], abs(stair["risers"] * stair["riser_height"] - 3000) < 1.5,
                                  abs(last_top + stair["riser_height"] - 3000) < 1.0), (18, True, True))
    check("层高调整同步房间楼梯洞", any(cut["stair"] == "S1" for cut in plan["rooms"][0].get("stair_cuts") or []), True)

    # confirm=False 保留默认待确认状态，只改几何/数值
    pending_plan = stair_plan(2800, "pending", "default")
    plan_storey.apply_storey_height(pending_plan, 2800, confirm=False)
    check("未确认入口保留默认待确认状态",
          (pending_plan["storey"]["height_source"], pending_plan["storey"]["height_status"]), ("default", "pending"))
    plan_storey.apply_storey_height(pending_plan, 3000, source="user", status="confirmed", confirm=True)
    check("显式层高确认后来源为人工", (pending_plan["storey"]["height"], pending_plan["storey"]["height_source"],
                                        pending_plan["storey"]["height_status"]), (3000, "user", "confirmed"))

    # 2. 变更预览与应用都返回具体柱构件提示，并同步楼梯；撤销恢复原始字节
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "active.L1.plan.json"
        profile_path = root / ".design-agent" / "project.json"
        base_plan = stair_plan(2800, "confirmed", "user")
        plan_path.write_text(json.dumps(base_plan, ensure_ascii=False), encoding="utf-8")
        original_bytes = plan_path.read_bytes()
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "plan_file": str(plan_path.resolve()),
            "plan_sha256": project_change._sha256(plan_path),
            "storey_height_mm": 2800, "storey_height_source": "user", "storey_height_status": "confirmed",
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        preview = project_change.compute_impact(root, profile_path, {"storey_height_mm": 3000})
        check("预览返回具体柱构件提示", (any("柱 C3" in item for item in preview["warnings"]),
                                          any("柱 C4" in item for item in preview["warnings"])), (True, True))
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3000}, "A_stair")
        after_plan = json.loads(plan_path.read_text(encoding="utf-8"))
        after_stair = after_plan["stairs"][0]
        after_last = max(step["z1"] for flight in after_stair["flights"] for step in flight["steps"])
        check("应用变更同步重排楼梯并返回柱提示",
              (applied["ok"], after_stair["risers"], abs(after_last + after_stair["riser_height"] - 3000) < 1.0,
               any("柱 C4" in item for item in applied["warnings"])), (True, 18, True, True))
        rolled = project_change.rollback_change(root, "A_stair")
        check("楼梯与柱高变更撤销恢复原始字节", (rolled["ok"], plan_path.read_bytes() == original_bytes), (True, True))
    finally:
        tmp.cleanup()

    # 3. 显式层高优先时不引入被拒绝的立面层高/来源/汇总
    f1 = stair_plan(3000, "confirmed", "user")
    f2 = stair_plan(3000, "confirmed", "user")
    for item in (f1, f2):
        item["stairs"] = []
        item["rooms"] = []
    building = {
        "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
        "floors": [
            {"level": 1, "height": 3000, "elevation": 0.0, "plan": f1},
            {"level": 2, "height": 3000, "elevation": 3000.0, "plan": f2},
        ],
        "assumptions": ["显式层高 3000"],
    }
    view = {"vertical": {"stack_levels": [0, 3600, 7200]}}
    pe.apply_elevations_to_building(building, [view], apply_heights=False)
    check("显式优先：不覆盖楼层标高/层高/汇总/来源",
          (building["storey"], [(f["height"], f["elevation"], f.get("elevation_source")) for f in building["floors"]],
           building["assumptions"]),
          ({"height": 3000}, [(3000, 0.0, None), (3000, 3000.0, None)], ["显式层高 3000"]))
    calibrated = copy.deepcopy(building)
    pe.apply_elevations_to_building(calibrated, [view])
    check("对照：有立面依据时才按标高链校准", (calibrated["storey"]["height"], calibrated["floors"][1]["height"],
                                              calibrated["floors"][1].get("elevation_source")), (3600, 3600, "elevation"))

    # 4. 楼层竖向连续性冲突：重叠/断开拦截，错层/非通高墙不强制
    def example_plan(height):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": 1,
            "storey": {"height": height, "height_source": "user", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "height": height, "thickness": 200} for i, pt in enumerate(corners)],
            "openings": [{"id": "D1", "wall": "W1", "type": "door", "offset": 700, "width": 900, "height": 2100, "sill": 0}],
            "columns": [{"id": "C0", "center": [2000, 2000], "width": 400, "depth": 300, "height": height}],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    def two_floor_building(h1, h2, elevation2):
        return {
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": h1},
            "floors": [
                {"level": 1, "height": h1, "elevation": 0.0, "plan": example_plan(h1)},
                {"level": 2, "height": h2, "elevation": elevation2, "plan": example_plan(h2)},
            ],
        }

    overlap_building = two_floor_building(3900, 3000, 3000.0)
    gap_building = two_floor_building(2600, 3000, 3000.0)
    contiguous_building = two_floor_building(3900, 3000, 3900.0)
    overlap_conflicts = plan_storey.building_elevation_conflicts(overlap_building)
    gap_conflicts = plan_storey.building_elevation_conflicts(gap_building)
    check("标高连续性：识别墙体重叠 900 mm", (len(overlap_conflicts), overlap_conflicts[0]["kind"], overlap_conflicts[0]["deviation_mm"]),
          (1, "overlap", 900.0))
    check("标高连续性：识别墙体断开 400 mm", (len(gap_conflicts), gap_conflicts[0]["kind"], gap_conflicts[0]["deviation_mm"]),
          (1, "gap", -400.0))
    check("标高连续性：连续楼层无冲突", plan_storey.building_elevation_conflicts(contiguous_building), [])
    split_building = copy.deepcopy(overlap_building)
    split_building["floors"][1]["elevation_source"] = "user"
    check("标高连续性：明确错层来源不强制连续", plan_storey.building_elevation_conflicts(split_building), [])
    partial_building = copy.deepcopy(overlap_building)
    for wall in partial_building["floors"][0]["plan"]["walls"]:
        wall["height"] = 1200
    check("标高连续性：下层仅有非通高墙不强制连续", plan_storey.building_elevation_conflicts(partial_building), [])
    _, _, blockers_overlap, _ = pmp.prepare_source(overlap_building)
    check("建模验收：标高冲突进入 blockers", any("不连续" in item and "重叠 900" in item for item in blockers_overlap), True)
    _, _, blockers_split, _ = pmp.prepare_source(split_building)
    check("建模验收：明确错层不拦截", [item for item in blockers_split if "不连续" in item], [])

    # 5. 验收核对楼梯总升高/末级/成品网格；旧踏步与新层高不一致必须拦截
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plan = example_plan(3000)
        plan["stairs"] = [make_stair(2800)]
        stale_path = root / "stale.plan.json"
        stale_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        stale_report = pmp.run_pipeline(stale_path, root / "stale_job")
        check("楼梯未随层高重排时验收拦截", (stale_report["readyToDeliver"],
                                              any("楼梯 S1" in item for item in stale_report["blockers"])), (False, True))
        plan["stairs"] = [make_stair(2800)]
        plan["storey"]["height"] = 2800
        for wall in plan["walls"]:
            wall["height"] = 2800
        plan["storey"]["height_source"] = "user"
        plan_storey.apply_storey_height(plan, 3000, source="user", status="confirmed")
        fixed_path = root / "fixed.plan.json"
        fixed_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        fixed_report = pmp.run_pipeline(fixed_path, root / "fixed_job")
        check("楼梯重排后自动验收通过", (fixed_report["readyToDeliver"], fixed_report["blockers"]), (True, []))
        _, _, _ = gv.read_meshes(root / "fixed_job" / "model.glb")
        verified = gv.verify_model(json.loads((root / "fixed_job" / "source.plan.json").read_text(encoding="utf-8")),
                                   root / "fixed_job" / "model.glb")
        ids = {item["id"]: item["status"] for item in verified["results"]}
        check("验收结果包含楼梯总升高/末级/网格顶点",
              (ids.get("1:stair:S1:total_rise"), ids.get("1:stair:S1:last_step"), ids.get("1:stair:S1:mesh_last_step")),
              ("pass", "pass", "pass"))
    finally:
        tmp.cleanup()

    # 6. 回滚保留人工标高、旧版基准偏移完全恢复原始字节
    def building_project(td, elevations):
        root = Path(td)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        floors = []
        for index, elevation in enumerate(elevations, start=1):
            path = plans_dir / ("active.L%d.plan.json" % index)
            plan_data = example_plan(3000)
            plan_data["level"] = index
            path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
            floors.append({"level": index, "plan_path": str(path), "height": 3000,
                           "elevation": float(elevation), "plan": json.loads(path.read_text(encoding="utf-8"))})
        building_path = plans_dir / "house.building.json"
        building_path.write_text(json.dumps({
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000}, "floors": floors,
        }, ensure_ascii=False), encoding="utf-8")
        profile_path = root / ".design-agent" / "project.json"
        bound_plan = plans_dir / "active.L3.plan.json"
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "plan_file": str(bound_plan.resolve()),
            "plan_sha256": project_change._sha256(bound_plan),
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        return building_path, profile_path

    tmp = tempfile.TemporaryDirectory()
    try:
        building_path, profile_path = building_project(tmp.name, [0, 3000, 6000])
        check("人工标高回滚：变更应用成功", project_change.apply_change(root=Path(tmp.name), profile_path=profile_path,
                                                                       change={"storey_height_mm": 3900, "level": 1}, version_id="A_man")["ok"], True)
        data = json.loads(building_path.read_text(encoding="utf-8"))
        data["floors"][2]["elevation"] = 7123
        building_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        rolled = project_change.rollback_change(tmp.name, "A_man")
        summary = [[f["height"], f["elevation"]] for f in json.loads(building_path.read_text(encoding="utf-8"))["floors"]]
        check("回滚保留手工修改的楼层标高", (rolled["ok"], summary[2][1], any("人工编辑" in item for item in rolled["warnings"])),
              (True, 7123, True))
    finally:
        tmp.cleanup()

    tmp = tempfile.TemporaryDirectory()
    try:
        building_path, profile_path = building_project(tmp.name, [40, 3040, 6040])
        original_bytes = building_path.read_bytes()
        check("旧版校准偏移回滚：变更应用成功", project_change.apply_change(root=Path(tmp.name), profile_path=profile_path,
                                                                           change={"storey_height_mm": 3900, "level": 1}, version_id="A_leg")["ok"], True)
        after_leg = json.loads(building_path.read_text(encoding="utf-8"))
        check("旧版校准偏移变更后按新层高重算", [f["elevation"] for f in after_leg["floors"]], [0.0, 3900.0, 6900.0])
        rolled = project_change.rollback_change(tmp.name, "A_leg")
        restored = json.loads(building_path.read_text(encoding="utf-8"))
        check("旧版校准偏移完全撤销恢复原标高与字节",
              (rolled["ok"], [f["elevation"] for f in restored["floors"]], building_path.read_bytes() == original_bytes),
              (True, [40.0, 3040.0, 6040.0], True))
    finally:
        tmp.cleanup()

    # 7. 人工审核改柱高同步把来源标为人工
    corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
    base = {
        "schema": "design-agent/plan@1", "storey": {"height": 3000},
        "walls": [{"id": "W%d" % i, "start": pt, "end": corners[(i + 1) % 4], "thickness": 200, "height": 3000}
                  for i, pt in enumerate(corners)],
        "columns": [{"id": "K1", "center": [1000, 1000], "width": 200, "depth": 200, "height": 3000, "height_source": "storey"}],
        "openings": [], "rooms": [{"id": "R1", "name": "客厅", "polygon": corners}],
    }
    edited = copy.deepcopy(base)
    edited["columns"][0]["height"] = 1500
    revised, report = pvr.revise(base, edited)
    check("人工审核改柱高记录修订并标记来源为人工",
          (revised["columns"][0]["height"], revised["columns"][0].get("height_source"),
           any(item["kind"] == "column" and "高度" in item["detail"] for item in report["revisions"])),
          (1500, "user", True))


def test_round10_verification_gaps():
    section("第十轮：地下室/首层衔接、楼梯中间踏步验收、人工洞口与独立标高保护、校准台标高同步与同值确认")
    import copy
    import plan_model_pipeline as pmp
    import plan_storey
    import plan_vertical
    import project_change

    def example_plan(height=3000, level=1):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"height": height, "height_source": "user", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "height": height, "thickness": 200} for i, pt in enumerate(corners)],
            "openings": [{"id": "D1", "wall": "W1", "type": "door", "offset": 700, "width": 900, "height": 2100, "sill": 0}],
            "columns": [{"id": "C0", "center": [2000, 2000], "width": 400, "depth": 300, "height": height}],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    def building_floors(specs):
        floors = []
        for spec in specs:
            floors.append({
                "level": spec["level"], "height": spec["height"], "elevation": spec["elevation"],
                **({"elevation_source": spec["source"]} if spec.get("source") else {}),
                "plan": example_plan(spec["height"], spec["level"]),
            })
        return {"schema": "design-agent/building@1", "units": "mm", "storey": {"height": specs[0]["height"]}, "floors": floors}

    # 1. 地下一层与首层交界同样核对连续性；预览、应用与验收都给出拦截
    below_overlap = building_floors([
        {"level": -1, "height": 3900, "elevation": -3000.0, "source": "elevation"},
        {"level": 1, "height": 3000, "elevation": 0.0, "source": "elevation"},
    ])
    below_gap = building_floors([
        {"level": -1, "height": 2600, "elevation": -3000.0, "source": "elevation"},
        {"level": 1, "height": 3000, "elevation": 0.0, "source": "elevation"},
    ])
    below_auto = building_floors([
        {"level": -1, "height": 3900, "elevation": -3900.0},
        {"level": 1, "height": 3000, "elevation": 0.0},
    ])
    overlap_conflicts = plan_storey.building_elevation_conflicts(below_overlap)
    gap_conflicts = plan_storey.building_elevation_conflicts(below_gap)
    check("地下室与首层：识别重叠 900 mm",
          (len(overlap_conflicts), overlap_conflicts[0]["lower_level"], overlap_conflicts[0]["upper_level"],
           overlap_conflicts[0]["kind"], overlap_conflicts[0]["deviation_mm"]), (1, -1, 1, "overlap", 900.0))
    check("地下室与首层：识别断开 400 mm",
          (len(gap_conflicts), gap_conflicts[0]["kind"], gap_conflicts[0]["deviation_mm"]), (1, "gap", -400.0))
    check("地下室与首层：自动累加连续无冲突", plan_storey.building_elevation_conflicts(below_auto), [])
    _, _, blockers_below, _ = pmp.prepare_source(below_overlap)
    check("地下室与首层：验收 blockers 拦截", any("第 -1 层" in item and "不连续" in item for item in blockers_below), True)

    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        floors = []
        for level, elevation in ((-1, -3000.0), (1, 0.0)):
            path = plans_dir / ("active.L%d.plan.json" % level)
            path.write_text(json.dumps(example_plan(3000, level), ensure_ascii=False), encoding="utf-8")
            floors.append({"level": level, "plan_path": str(path), "height": 3000, "elevation": elevation,
                           "elevation_source": "elevation", "plan": json.loads(path.read_text(encoding="utf-8"))})
        building_path = plans_dir / "house.building.json"
        building_path.write_text(json.dumps({
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000}, "floors": floors,
        }, ensure_ascii=False), encoding="utf-8")
        profile_path = root / ".design-agent" / "project.json"
        bound = plans_dir / "active.L1.plan.json"
        profile_path.write_text(json.dumps({
            "schema": "design-agent/project@1", "plan_file": str(bound.resolve()),
            "plan_sha256": project_change._sha256(bound),
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed", "decisions": [],
        }, ensure_ascii=False), encoding="utf-8")
        preview = project_change.compute_impact(root, profile_path, {"storey_height_mm": 3900, "level": -1})
        check("地下室与首层：预览返回不连续警告", any("第 -1 层" in item and "重叠 900" in item for item in preview["warnings"]), True)
        applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900, "level": -1}, "A_below")
        check("地下室与首层：应用返回不连续警告", (applied["ok"], any("第 -1 层" in item and "不连续" in item for item in applied["warnings"])), (True, True))
        report = pmp.run_pipeline(building_path, root / "job")
        check("地下室与首层：交付验收拦截", (report["readyToDeliver"], any("不连续" in item for item in report["blockers"])), (False, True))
    finally:
        tmp.cleanup()

    # 2. 楼梯中间踏步缺失/异常/缺级数均不得通过验收
    def make_stair(height, far=3800):
        stair, _warnings = plan_vertical.layout_stair("y", 0, 2400, 0, far, 1, 280, height, sid="S1")
        return json.loads(json.dumps(stair))

    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)

        def stair_report(tag, plan_data):
            path = root / (tag + ".plan.json")
            path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
            return pmp.run_pipeline(path, root / tag)

        good = example_plan(3000)
        good["stairs"] = [make_stair(3000)]
        reference = stair_report("reference", good)
        check("楼梯对照：合格踏步通过验收", (reference["readyToDeliver"], reference["blockers"]), (True, []))
        missing = copy.deepcopy(good)
        missing["stairs"][0]["flights"][0]["steps"].pop(2)
        report_missing = stair_report("missing", missing)
        check("楼梯缺级不得通过", (report_missing["readyToDeliver"],
                                    any("踏步总数" in item or "第 1 跑踏步数" in item for item in report_missing["blockers"])), (False, True))
        uneven = copy.deepcopy(good)
        uneven["stairs"][0]["flights"][0]["steps"][2]["z1"] += 120
        report_uneven = stair_report("uneven", uneven)
        check("楼梯中间踏步异常不得通过", (report_uneven["readyToDeliver"],
                                            any("步高序列" in item for item in report_uneven["blockers"])), (False, True))
        stale = example_plan(3000)
        stale["stairs"] = [make_stair(2800)]
        report_stale = stair_report("stale", stale)
        check("旧层高楼梯不得通过", (report_stale["readyToDeliver"], any("总升高" in item for item in report_stale["blockers"])), (False, True))
        no_count = copy.deepcopy(stale)
        no_count["stairs"][0].pop("risers")
        report_no_count = stair_report("no_count", no_count)
        check("缺级数信息视为未验收", (report_no_count["readyToDeliver"],
                                        any("信息完整" in item for item in report_no_count["blockers"])), (False, True))
    finally:
        tmp.cleanup()

    # 3. 人工/图纸来源洞口在降低层高时保留原尺寸、提示冲突并阻止交付
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        plan_path = plans_dir / "active.L3.plan.json"
        profile_path = root / ".design-agent" / "project.json"

        def opening_plan(source):
            plan_data = example_plan(3000, 3)
            plan_data["openings"] = [{"id": "O1", "wall": "W1", "type": "window", "offset": 1200, "width": 1000,
                                      "sill": 900, "height": 2000, "height_source": source}]
            return plan_data

        for source in ("user", "manual"):
            plan_path.write_text(json.dumps(opening_plan(source), ensure_ascii=False), encoding="utf-8")
            profile_path.write_text(json.dumps({
                "schema": "design-agent/project@1", "plan_file": str(plan_path.resolve()),
                "plan_sha256": project_change._sha256(plan_path),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed", "decisions": [],
            }, ensure_ascii=False), encoding="utf-8")
            preview = project_change.compute_impact(root, profile_path, {"storey_height_mm": 2600})
            applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 2600}, "A_open_" + source)
            after = json.loads(plan_path.read_text(encoding="utf-8"))
            report = pmp.run_pipeline(plan_path, root / ("job_" + source))
            check("人工洞口降低层高：保留原尺寸并提示冲突 " + source,
                  (applied["ok"], after["openings"][0]["height"], any("洞口 O1" in item and "保留原尺寸" in item for item in preview["warnings"]),
                   any("洞口 O1" in item and "保留原尺寸" in item for item in applied["warnings"]),
                   report["readyToDeliver"], any("洞口顶超出层高" in item for item in report["blockers"])),
                  (True, 2000, True, True, False, True))
            raised = project_change.apply_change(root, profile_path, {"storey_height_mm": 3000}, "B_open_" + source)
            final = json.loads(plan_path.read_text(encoding="utf-8"))
            final_report = pmp.run_pipeline(plan_path, root / ("job_final_" + source))
            check("人工洞口恢复层高后保留原尺寸并可交付 " + source,
                  (raised["ok"], final["openings"][0]["height"], final_report["readyToDeliver"]), (True, 2000, True))
        auto_plan = opening_plan("")
        messages = []
        plan_storey.apply_storey_height(auto_plan, 2600, source="user", status="confirmed", warnings=messages)
        check("无来源洞口裁短时给出提示", (auto_plan["openings"][0]["height"], any("洞口 O1" in item and "裁短" in item for item in messages)), (1700, True))
    finally:
        tmp.cleanup()

    # 4. 独立/错层/人工标高在变更与回滚中统一保护
    for source in ("manual", "split", "independent"):
        tmp = tempfile.TemporaryDirectory()
        try:
            root = Path(tmp.name)
            plans_dir = root / ".design-agent" / "plans"
            plans_dir.mkdir(parents=True)
            floors = []
            for level, elevation in ((1, 0.0), (2, 3500.0)):
                path = plans_dir / ("active.L%d.plan.json" % level)
                path.write_text(json.dumps(example_plan(3000, level), ensure_ascii=False), encoding="utf-8")
                floor = {"level": level, "plan_path": str(path), "height": 3000, "elevation": elevation,
                         "plan": json.loads(path.read_text(encoding="utf-8"))}
                if level == 2:
                    floor["elevation_source"] = source
                floors.append(floor)
            building_path = plans_dir / "house.building.json"
            building_path.write_text(json.dumps({
                "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000}, "floors": floors,
            }, ensure_ascii=False), encoding="utf-8")
            original_bytes = building_path.read_bytes()
            profile_path = root / ".design-agent" / "project.json"
            bound = plans_dir / "active.L1.plan.json"
            profile_path.write_text(json.dumps({
                "schema": "design-agent/project@1", "plan_file": str(bound.resolve()),
                "plan_sha256": project_change._sha256(bound),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed", "decisions": [],
            }, ensure_ascii=False), encoding="utf-8")
            applied = project_change.apply_change(root, profile_path, {"storey_height_mm": 3900, "level": 1}, "A_" + source)
            after = json.loads(building_path.read_text(encoding="utf-8"))
            check("独立标高保护 " + source, (applied["ok"], after["floors"][1]["elevation"], after["floors"][1].get("elevation_source")),
                  (True, 3500.0, source))
            rolled = project_change.rollback_change(root, "A_" + source)
            check("独立标高回滚恢复原始整楼 " + source, (rolled["ok"], building_path.read_bytes() == original_bytes), (True, True))
        finally:
            tmp.cleanup()

    # 5. 校准台：水平平移不改标高、改层高同步汇总并报冲突、同值确认生效
    def calibrate_cli(path, payload):
        decisions_path = path.parent / "decisions.json"
        decisions_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, "-X", "utf8", str(SCRIPTS / "plan_calibrate.py"), "apply-decisions",
             "--building", str(path), "--decisions", str(decisions_path)],
            capture_output=True, text=True, encoding="utf-8",
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr or proc.stdout)
        return json.loads(proc.stdout)

    def calibration_building(td):
        root = Path(td)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        floors = []
        for level, elevation in ((1, 0.0), (2, 3000.0)):
            path = plans_dir / ("active.L%d.plan.json" % level)
            plan_data = example_plan(3000, level)
            plan_data["storey"] = {"height": 3000, "height_source": "calibrated", "height_status": "confirmed"}
            path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
            floors.append({"level": level, "plan_path": str(path), "height": 3000, "elevation": elevation,
                           "elevation_source": "elevation", "plan": json.loads(path.read_text(encoding="utf-8"))})
        building_path = plans_dir / "house.building.json"
        building_path.write_text(json.dumps({
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000, "per_floor": {"1": 3000, "2": 3000}},
            "floors": floors,
        }, ensure_ascii=False), encoding="utf-8")
        return building_path

    tmp = tempfile.TemporaryDirectory()
    try:
        building_path = calibration_building(tmp.name)
        data = json.loads(building_path.read_text(encoding="utf-8"))
        data["floors"][1]["elevation"] = 3500.0
        data["floors"][1]["elevation_source"] = "manual"
        building_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        calibrate_cli(building_path, {"floor_offsets": {"1": [50, 0]}})
        moved = json.loads(building_path.read_text(encoding="utf-8"))
        check("校准台水平平移不覆盖手工标高", (moved["floors"][1]["elevation"], moved["floors"][1].get("elevation_source"),
                                               moved["floors"][0]["plan"]["walls"][0]["start"][0]), (3500.0, "manual", 50.0))
    finally:
        tmp.cleanup()

    tmp = tempfile.TemporaryDirectory()
    try:
        building_path = calibration_building(tmp.name)
        report = calibrate_cli(building_path, {"floor_heights": {"1": 3900}})
        updated = json.loads(building_path.read_text(encoding="utf-8"))
        check("校准台改层高同步整楼汇总", (updated["storey"].get("per_floor", {}).get("1"), updated["floors"][0]["height"],
                                          updated["floors"][0]["plan"]["storey"]["height"]), (3900.0, 3900.0, 3900))
        check("校准台改层高不静默改写校准标高",
              (updated["floors"][1]["elevation"], updated["floors"][1].get("elevation_source")), (3000.0, "elevation"))
        check("校准台改层高报告标高冲突", any("不连续" in str(item.get("detail")) for item in report.get("conflicts") or []), True)
    finally:
        tmp.cleanup()

    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plan_path = root / "single.plan.json"
        plan_data = example_plan(2800, 1)
        plan_data["storey"] = {"height": 2800, "height_source": "default", "height_status": "pending"}
        plan_path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
        calibrate_cli(plan_path, {"floor_heights": {"1": 2800}})
        confirmed = json.loads(plan_path.read_text(encoding="utf-8"))
        check("校准入口同值确认生效", (confirmed["storey"]["height"], confirmed["storey"]["height_source"],
                                      confirmed["storey"]["height_status"],
                                      pmp.pending_height_confirmations(confirmed)), (2800, "user", "confirmed", []))
    finally:
        tmp.cleanup()


def main():
    test_mixed_wall_heights()
    test_quantity_bedroom()
    test_quantity_bathroom()
    test_quantity_ceiling_height()
    test_height_source_status()
    test_script_version_metadata()
    test_missing_python_dependency_message()
    test_codecheck()
    test_codecheck_wide_door()
    test_codecheck_narrow_door()
    test_codecheck_clear_height()
    test_codecheck_low_confidence_area()
    test_codecheck_targets_and_clause_ref()
    test_plan_audit()
    test_review_marks_preserved_across_rerun()
    test_review_issue_marks()
    test_codecheck_region_and_mandatory()
    test_price()
    test_xlsx()
    test_extract_two_rooms()
    test_extract_roundtrip()
    test_extract_multi_frame()
    test_frame_metadata()
    test_drawing_catalog()
    test_opening_schedule()
    test_original_check()
    test_project_change()
    test_plan_budget()
    test_plan_schemes()
    test_clash_check()
    test_client_feedback()
    test_project_delivery()
    test_delivery_stale_versions()
    test_plan_evidence()
    test_extract_columns_and_codes()
    test_opening_width_from_code()
    test_room_confidence()
    test_building_type()
    test_codecheck_uncovered()
    test_frames_tiled_sheet()
    test_text_point()
    test_room_regions()
    test_codecheck_low_coverage()
    test_room_region_merged_labels()
    test_verify_closed_loop()
    test_building_levels()
    test_verify_building()
    test_columns_and_stairs()
    test_room_outline_corners()
    test_column_spans()
    test_axes()
    test_axis_layer_roles()
    test_furnish_checks()
    test_furnish_columns_and_coordinates()
    test_align_floors()
    test_room_column_cut()
    test_roof_levels()
    test_plan_to_layout()
    test_layout_polygon_rooms()
    test_stairs_railings_roof()
    test_pitched_roof()
    test_pitched_roof_concave()
    test_roof_fixtures()
    test_stair_layout_invariants()
    test_revise_site_and_storey()
    test_plan_revise()
    test_package_a()
    test_package_b()
    test_package_c()
    test_calibration_workbench()
    test_calibration_dxf_export()
    test_glb_and_web_report()
    test_report_codecheck_verdict()
    test_layer_coverage_gate()
    test_curved_walls()
    test_curved_wall_downstream()
    test_plan_to_revit()
    test_p3_host_normalization()
    test_p3_revit_measure_loop()
    test_pipeline_status()
    test_round9_height_stairs_columns()
    test_round10_verification_gaps()
    test_round11_opening_protection_and_diagnosis()
    test_round12_edit_order_and_partial_confirmation()
    test_round13_review_height_sync_and_history()
    test_round14_new_column_height_source()
    test_round15_deleted_column_id_reuse()
    test_round16_height_source_edge_cases()
    test_round17_redraw_opening_and_source_reset()
    test_round18_reversed_wall_opening_offset()
    test_round19_opening_one_to_one_matching()
    test_round21_multifloor_budget_sync_and_delivery()
    test_round22_partial_empty_budget_sync_conflict_and_xlsx_meta()
    test_round23_multifloor_report_and_delivery_unification()
    test_round24_delivery_quote_pairing_building_validity_and_clash_sync()
    test_round25_opening_sync_missing_contour_height_conflict_and_excluded_floor()
    test_round26_single_floor_contour_pricing_and_column_sync()
    test_round27_legacy_xlsx_pure_qty_and_manual_qty_consistency()
    test_round28_large_quote_meta_chunking_and_whitespace()
    test_round29_excel_waste_formula_and_invalid_price_guard()
    test_round30_json_numeric_validation_alt_waste_and_auto_qty()
    test_round31_unified_quote_completeness_total_and_legacy_auto_qty()
    test_round32_html_provenance_currency_and_premeta_legacy()
    test_round33_html_media_provenance_history_and_no_abs_paths()

    print(f"\n通过 {len(PASS)}，失败 {len(FAIL)}")
    if FAIL:
        for name, got, want in FAIL:
            print(f"  ❌ {name}：得到 {got!r}，期望 {want!r}")
        return 1
    return 0


def test_round11_opening_protection_and_diagnosis():
    section("第十一轮：房间改名保护人工窗高、洞口字段来源与旧数据迁移、校准诊断实时化")
    import copy
    import plan_calibrate
    import plan_model_pipeline as pmp
    import plan_revise as rev
    import plan_storey

    def opening_plan(height=3000, level=1, opening=None):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"height": height, "height_source": "user", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "height": height, "thickness": 200} for i, pt in enumerate(corners)],
            "openings": [opening or {"id": "C1", "wall": "W1", "type": "window", "offset": 700,
                                     "width": 1000, "sill": 900, "height": 1500}],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    # 1. 无关编辑（仅房间改名）不得改变受保护洞口；超高继续保留并阻止交付
    protected = opening_plan(2600, opening={
        "id": "C1", "wall": "W1", "type": "window", "offset": 700, "width": 1000,
        "sill": 900, "height": 2000, "height_source": "user", "manual": True,
    })
    protected["review"] = {"status": "confirmed", "revisions": ["修改门窗 C1：高 1500 → 2000"]}
    renamed = copy.deepcopy(protected)
    renamed["rooms"][0]["name"] = "卧室A"
    revised, report = rev.revise(protected, renamed)
    c1 = revised["openings"][0]
    check("房间改名保留受保护窗高并提示", (c1["height"], any("保留原尺寸" in w for w in report["warnings"])), (2000, True))
    check("房间改名修订记录不含洞口高度变化",
          [item for item in report["revisions"] if item["kind"] == "opening" and "高" in item.get("detail", "")], [])
    tmp = tempfile.TemporaryDirectory()
    try:
        path = Path(tmp.name) / "renamed.plan.json"
        path.write_text(json.dumps(revised, ensure_ascii=False), encoding="utf-8")
        pipeline = pmp.run_pipeline(path, Path(tmp.name) / "job")
        check("改名后受保护洞口超高仍阻止交付",
              (pipeline["readyToDeliver"], any("洞口顶超出层高" in item for item in pipeline["blockers"])), (False, True))
    finally:
        tmp.cleanup()

    # 2. 旧数据仅 manual 标记时，按人工修订记录识别需要保护的尺寸
    legacy = opening_plan(3000, opening={
        "id": "C1", "wall": "W1", "type": "window", "offset": 700, "width": 1000,
        "sill": 900, "height": 2000, "manual": True,
    })
    legacy["review"] = {"status": "confirmed", "revisions": ["修改门窗 C1：高 1500 → 2000"]}
    messages = []
    plan_storey.apply_storey_height(legacy, 2600, source="user", status="confirmed", warnings=messages)
    check("旧数据修订记录识别人工窗高并保留", (legacy["openings"][0]["height"], any("保留原尺寸" in w for w in messages)), (2000, True))
    legacy_edited = copy.deepcopy(legacy)
    legacy_edited["rooms"][0]["name"] = "卧室"
    legacy_revised, _legacy_report = rev.revise(legacy, legacy_edited)
    check("旧数据修订记录迁移为字段来源", (legacy_revised["openings"][0]["height"], legacy_revised["openings"][0].get("height_source")), (2000, "user"))

    # 3. 只改过宽度的洞口不得锁住高度；重建裁短进入修订记录
    width_only = opening_plan(3000, opening={
        "id": "C1", "wall": "W1", "type": "window", "offset": 700, "width": 1200,
        "sill": 900, "height": 2000, "manual": True,
    })
    width_only["review"] = {"status": "confirmed", "revisions": ["修改门窗 C1：宽 1000 → 1200"]}
    width_messages = []
    plan_storey.apply_storey_height(width_only, 2600, source="user", status="confirmed", warnings=width_messages)
    check("只改宽度的洞口高度仍按层高裁短", (width_only["openings"][0]["height"], any("裁短" in w for w in width_messages)), (1700, True))
    width_edited = copy.deepcopy(width_only)
    width_edited["openings"][0]["sill"] = 1800
    width_edited["rooms"][0]["name"] = "卧室"
    width_revised, width_report = rev.revise(width_only, width_edited)
    check("重建裁短进入修订记录",
          (width_revised["openings"][0]["height"],
           width_revised["openings"][0].get("height_source"),
           any(item["kind"] == "opening" and "重建" in item.get("detail", "") for item in width_report["revisions"])),
          (800, None, True))

    # 4. 精修改高度/窗台分别记录字段来源；只改宽度不锁定尺寸
    base = opening_plan(3000)
    height_edit = copy.deepcopy(base)
    height_edit["openings"][0]["height"] = 2000
    height_doc, _ = rev.revise(base, height_edit)
    check("精修改高度记录 height_source", (height_doc["openings"][0].get("height_source"), height_doc["openings"][0].get("sill_source")), ("user", None))
    sill_edit = copy.deepcopy(base)
    sill_edit["openings"][0]["sill"] = 1000
    sill_doc, _ = rev.revise(base, sill_edit)
    check("精修改窗台记录 sill_source", (sill_doc["openings"][0].get("sill_source"), sill_doc["openings"][0].get("height_source")), ("user", None))
    width_edit = copy.deepcopy(base)
    width_edit["openings"][0]["width"] = 1200
    width_doc, _ = rev.revise(base, width_edit)
    check("精修只改宽度不锁定高度/窗台来源", (width_doc["openings"][0].get("height_source"), width_doc["openings"][0].get("sill_source")), (None, None))

    # 5. 校准台只改洞口高度时记录来源，降层高时保留并拦截
    def calibrate(path, payload):
        decisions_path = path.parent / "decisions.json"
        decisions_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, "-X", "utf8", str(SCRIPTS / "plan_calibrate.py"), "apply-decisions",
             "--building", str(path), "--decisions", str(decisions_path)],
            capture_output=True, text=True, encoding="utf-8",
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr or proc.stdout)
        return json.loads(proc.stdout)

    tmp = tempfile.TemporaryDirectory()
    try:
        plan_path = Path(tmp.name) / "single.plan.json"
        plan_path.write_text(json.dumps(opening_plan(3000), ensure_ascii=False), encoding="utf-8")
        calibrate(plan_path, {"opening_overrides": [{"level": 1, "id": "C1", "height": 2000}]})
        calibrated = json.loads(plan_path.read_text(encoding="utf-8"))
        check("校准台改洞口高度记录来源", calibrated["openings"][0].get("height_source"), "manual")
        plan_storey.apply_storey_height(calibrated, 2600, source="user", status="confirmed")
        check("校准台改过的洞口降层高保留原尺寸", calibrated["openings"][0]["height"], 2000)
    finally:
        tmp.cleanup()

    # 6. 校准诊断：冲突解除后不残留；已确认层高不再提示默认值
    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        building_path = plans_dir / "house.building.json"

        def write_building(default_pending=False):
            floors = []
            for level, elevation in ((1, 0.0), (2, 3000.0)):
                plan_data = opening_plan(3000, level)
                plan_data["storey"] = {"height": 3000, "height_source": "calibrated", "height_status": "confirmed"}
                if default_pending:
                    plan_data["storey"] = {"height": 2800, "height_source": "default", "height_status": "pending"}
                path = plans_dir / ("active.L%d.plan.json" % level)
                path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
                floors.append({"level": level, "plan_path": str(path), "height": 2800 if default_pending else 3000,
                               "elevation": elevation, "elevation_source": "elevation", "plan": plan_data})
            building_path.write_text(json.dumps({
                "schema": "design-agent/building@1", "units": "mm",
                "storey": {"height": 2800 if default_pending else 3000}, "floors": floors,
            }, ensure_ascii=False), encoding="utf-8")

        write_building()
        conflict_doc = calibrate(building_path, {"floor_heights": {"1": 3900}})
        check("标高冲突时诊断给出告警", any("不连续" in str(c) for c in conflict_doc["conflicts"]), True)
        resolved_doc = calibrate(building_path, {"floor_heights": {"1": 3000}})
        check("冲突解除后诊断不残留", any("不连续" in str(c) for c in resolved_doc["conflicts"]), False)
        shift_doc = calibrate(building_path, {"floor_offsets": {"2": [10, 0]}})
        check("平移后诊断不残留旧冲突", any("不连续" in str(c) for c in shift_doc["conflicts"]), False)
        stale = json.loads(building_path.read_text(encoding="utf-8"))
        stale.setdefault("warnings", []).append("第 1 层墙顶 3900 mm 与第 2 层楼面 3000 mm 不连续（重叠 900 mm），请调整层高或楼层标高后重新核对")
        stale_diag = plan_calibrate._build_diagnosis(stale)
        check("历史动态告警不当作实时冲突展示", any("不连续" in str(c) for c in stale_diag["conflicts"]), False)

        write_building(default_pending=True)
        pending_doc = calibrate(building_path, {})
        check("默认层高待确认时给出提示", any("默认层高" in str(c) for c in pending_doc["conflicts"]), True)
        confirmed_doc = calibrate(building_path, {"floor_heights": {"1": 2800, "2": 2800}})
        check("同值确认后不再提示默认层高", any("默认层高" in str(c) for c in confirmed_doc["conflicts"]), False)
    finally:
        tmp.cleanup()


def test_round12_edit_order_and_partial_confirmation():
    section("第十二轮：窗高编辑顺序一致、只改窗台不锁窗高、部分楼层确认诊断")
    import copy
    import plan_calibrate
    import plan_model_pipeline as pmp
    import plan_revise as rev

    def opening_plan(height=2600, level=1, opening=None):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"height": height, "height_source": "user", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "height": height, "thickness": 200} for i, pt in enumerate(corners)],
            "openings": [opening or {"id": "C1", "wall": "W1", "type": "window", "offset": 700,
                                     "width": 1000, "sill": 900, "height": 1500}],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plan_path = root / "active.L3.plan.json"

        def run_pipeline(plan_doc, tag):
            plan_path.write_text(json.dumps(plan_doc, ensure_ascii=False), encoding="utf-8")
            return pmp.run_pipeline(plan_path, root / tag)

        # 1. 先降层高再首次输入超高窗高：保留用户请求值并阻断，重复提交结果一致
        base = opening_plan(2600)
        edited = copy.deepcopy(base)
        edited["openings"][0].update(height=2000, manual=True)
        first_doc, first_report = rev.revise(base, edited)
        first_pipeline = run_pipeline(first_doc, "first")
        check("首次输入超高窗高保留请求值并记录人工来源",
              (first_doc["openings"][0]["height"], first_doc["openings"][0].get("height_source"),
               any("保留原尺寸" in w for w in first_report["warnings"]),
               any("重建" in item.get("detail", "") and "高" in item.get("detail", "") for item in first_report["revisions"])),
              (2000, "user", True, False))
        check("首次输入超高窗高阻止交付",
              (first_pipeline["readyToDeliver"], any("洞口顶超出层高" in item for item in first_pipeline["blockers"])), (False, True))
        repeat_edited = copy.deepcopy(first_doc)
        repeat_edited["openings"][0].update(height=2000, manual=True)
        repeat_doc, _repeat_report = rev.revise(first_doc, repeat_edited)
        repeat_pipeline = run_pipeline(repeat_doc, "repeat")
        check("同值重复提交与首次输入结果一致",
              (repeat_doc["openings"][0]["height"], repeat_pipeline["readyToDeliver"],
               repeat_pipeline["readyToDeliver"] == first_pipeline["readyToDeliver"]), (2000, False, True))

        # 2. 净高足够的新尺寸正常保存并放行
        within_base = opening_plan(2600)
        within_edited = copy.deepcopy(within_base)
        within_edited["openings"][0].update(height=1600, manual=True)
        within_doc, _ = rev.revise(within_base, within_edited)
        within_pipeline = run_pipeline(within_doc, "within")
        check("净高足够的窗高正常保存并放行",
              (within_doc["openings"][0]["height"], within_doc["openings"][0].get("height_source"), within_pipeline["readyToDeliver"]),
              (1600, "user", True))

        # 3. 只改窗台导致自动裁短：记录窗台来源，自动裁出的窗高不标成人工
        sill_base = opening_plan(3000)
        sill_edited = copy.deepcopy(sill_base)
        sill_edited["openings"][0].update(sill=1700, manual=True)
        sill_doc, sill_report = rev.revise(sill_base, sill_edited)
        check("只改窗台记录窗台来源且自动裁短窗高不标人工",
              (sill_doc["openings"][0]["sill"], sill_doc["openings"][0]["height"],
               sill_doc["openings"][0].get("sill_source"), sill_doc["openings"][0].get("height_source"),
               any("重建" in item.get("detail", "") and "高 1500 → 1300" in item.get("detail", "") for item in sill_report["revisions"])),
              (1700, 1300, "user", None, True))
    finally:
        tmp.cleanup()

    # 4. 部分楼层待确认时按具体层号提示；全部默认仍用全楼提示
    def calibrate(path, payload):
        decisions_path = path.parent / "decisions.json"
        decisions_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, "-X", "utf8", str(SCRIPTS / "plan_calibrate.py"), "apply-decisions",
             "--building", str(path), "--decisions", str(decisions_path)],
            capture_output=True, text=True, encoding="utf-8",
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr or proc.stdout)
        return json.loads(proc.stdout)

    tmp = tempfile.TemporaryDirectory()
    try:
        root = Path(tmp.name)
        plans_dir = root / ".design-agent" / "plans"
        plans_dir.mkdir(parents=True)
        building_path = plans_dir / "house.building.json"
        floors = []
        for level, elevation in ((1, 0.0), (2, 2800.0)):
            plan_data = opening_plan(2800, level)
            plan_data["storey"] = {"height": 2800, "height_source": "default", "height_status": "pending"}
            path = plans_dir / ("active.L%d.plan.json" % level)
            path.write_text(json.dumps(plan_data, ensure_ascii=False), encoding="utf-8")
            floors.append({"level": level, "plan_path": str(path), "height": 2800, "elevation": elevation, "plan": plan_data})
        building_path.write_text(json.dumps({
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 2800}, "floors": floors,
        }, ensure_ascii=False), encoding="utf-8")

        all_pending = calibrate(building_path, {})
        check("两层均待确认时使用全楼默认提示",
              any("所有楼层均使用默认层高" in str(c) for c in all_pending["conflicts"]), True)
        partial = calibrate(building_path, {"floor_heights": {"1": 2800}})
        partial_text = str(partial["conflicts"])
        check("仅二层待确认时提示具体层号而非全部楼层",
              ("第 2 层" in partial_text and "所有楼层" not in partial_text), True)
        different = calibrate(building_path, {"floor_heights": {"1": 3000}})
        check("层高不同时仍提示待确认楼层",
              ("第 2 层" in str(different["conflicts"]) and "待确认" in str(different["conflicts"])), True)
        confirmed = calibrate(building_path, {"floor_heights": {"1": 2800, "2": 2800}})
        check("全部确认后默认提示清除", any("默认层高" in str(c) for c in confirmed["conflicts"]), False)
    finally:
        tmp.cleanup()


def test_round13_review_height_sync_and_history():
    section("第十三轮：精修改层高联动墙柱、验收独立比对、自动重建记录不误认人工")
    import copy
    import plan_model_pipeline as pmp
    import plan_revise as rev
    import plan_storey

    def height_plan(height=3000, opening=None):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": 1,
            "storey": {"height": height, "height_source": "explicit", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": corners[0], "end": corners[1], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W2", "start": corners[1], "end": corners[2], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W3", "start": corners[2], "end": corners[3], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W4", "start": corners[3], "end": corners[0], "thickness": 200, "height": height, "height_source": "storey"},
            ],
            "openings": [opening] if opening else [],
            "columns": [
                {"id": "K1", "center": [1000, 1000], "width": 300, "depth": 300, "height": height, "height_source": "storey"},
                {"id": "K2", "center": [5000, 1000], "width": 300, "depth": 300, "height": 1500, "height_source": "user"},
                {"id": "K3", "center": [1000, 3000], "width": 300, "depth": 300, "height": 2800},
            ],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    # 1. 精修改层高同步跟随层高的墙柱，保留独立矮墙、显式异高柱并提示来源不明柱
    base = height_plan(3000)
    base["walls"].append({"id": "W5", "start": [3000, 0], "end": [3000, 1000], "thickness": 100, "height": 1200})
    edited = copy.deepcopy(base)
    edited["storey"]["height"] = 2700
    revised, report = rev.revise(base, edited)
    walls = {wall["id"]: wall for wall in revised["walls"]}
    columns = {column["id"]: column for column in revised["columns"]}
    check("精修改层高同步通高墙并保留独立矮墙",
          ([walls["W%d" % i]["height"] for i in range(1, 5)], walls["W5"]["height"]),
          ([2700, 2700, 2700, 2700], 1200))
    check("精修改层高同步自动柱并保留显式异高柱",
          (columns["K1"]["height"], columns["K1"].get("height_source"), columns["K2"]["height"], columns["K2"].get("height_source")),
          (2700, "storey", 1500, "user"))
    check("精修改层高对来源不明异高柱提示核实",
          (columns["K3"]["height"], any("K3" in item and "请核实" in item for item in report["warnings"])), (2800, True))
    check("精修修订记录包含层高变化", any(item["kind"] == "storey" for item in report["revisions"]), True)
    _prepared, _repairs, blockers, _assumptions = pmp.prepare_source(revised)
    check("精修联动后的墙柱通过验收源检查", blockers, [])

    # 2. 验收独立核对来源 storey 的墙柱高度与目标层高
    mismatch_wall = copy.deepcopy(revised)
    next(wall for wall in mismatch_wall["walls"] if wall["id"] == "W1")["height"] = 3000
    _, _, wall_blockers, _ = pmp.prepare_source(mismatch_wall)
    check("验收拦截来源 storey 但与层高不符的墙",
          any("W1" in item and "与层高 2700 mm 不一致" in item for item in wall_blockers), True)
    mismatch_column = copy.deepcopy(revised)
    next(column for column in mismatch_column["columns"] if column["id"] == "K1")["height"] = 3000
    _, _, column_blockers, _ = pmp.prepare_source(mismatch_column)
    check("验收拦截来源 storey 但与层高不符的柱",
          any("K1" in item and "与层高 2700 mm 不一致" in item for item in column_blockers), True)

    # 3. 同次手工改过的墙高不被层高联动覆盖，并记录人工来源
    manual_wall = copy.deepcopy(base)
    manual_wall["storey"]["height"] = 2700
    next(wall for wall in manual_wall["walls"] if wall["id"] == "W1")["height"] = 2400
    manual_doc, _ = rev.revise(base, manual_wall)
    wall_w1 = next(wall for wall in manual_doc["walls"] if wall["id"] == "W1")
    check("同次手工改墙高保留并标人工来源", (wall_w1["height"], wall_w1.get("height_source")), (2400, "user"))

    # 4. 自动重建裁短记录不当作人工改高；只改窗台/改名/降高与对照一致
    opening = {"id": "C1", "wall": "W1", "type": "window", "offset": 700, "width": 1000, "sill": 900, "height": 1500}
    base_open = height_plan(3000, opening=copy.deepcopy(opening))
    sill_edit = copy.deepcopy(base_open)
    next(item for item in sill_edit["openings"] if item["id"] == "C1").update(sill=1700, manual=True)
    first, _first_report = rev.revise(base_open, sill_edit)
    first_c1 = first["openings"][0]
    check("只改窗台后自动裁短不标人工来源",
          (first_c1["height"], first_c1.get("sill_source"), first_c1.get("height_source"),
           plan_storey.opening_protection(first_c1, first)), (1300, "user", None, (False, True)))
    renamed = copy.deepcopy(first)
    renamed["rooms"][0]["name"] = "卧室B"
    second, _ = rev.revise(first, renamed)
    second_c1 = second["openings"][0]
    check("改名后不把自动裁短高度迁移成人工值",
          (second_c1["height"], second_c1.get("height_source"), plan_storey.opening_protection(second_c1, second)),
          (1300, None, (False, True)))
    messages = []
    plan_storey.apply_storey_height(second, 2600, source="user", status="confirmed", warnings=messages)
    check("自动裁短窗高后续降层高按普通规则继续裁短",
          (second["openings"][0]["height"], any("裁短" in item for item in messages)), (900, True))
    legacy = height_plan(3000, opening={**opening, "height": 2000, "manual": True})
    legacy["review"] = {"status": "confirmed", "revisions": ["修改门窗 C1：高 1500 → 2000"]}
    check("旧版人工改高记录仍迁移为人工来源",
          plan_storey.opening_protection(legacy["openings"][0], legacy), (True, False))
    explicit = copy.deepcopy(base_open)
    next(item for item in explicit["openings"] if item["id"] == "C1").update(height=2000, manual=True)
    explicit_doc, _ = rev.revise(base_open, explicit)
    check("用户明确输入窗高仍标人工来源",
          (explicit_doc["openings"][0]["height"], explicit_doc["openings"][0].get("height_source")), (2000, "user"))


def test_round14_new_column_height_source():
    section("第十四轮：精修新增柱自动补高跟随层高、明确指定高度保持人工")
    import copy
    import plan_revise as rev
    import plan_storey

    def base_plan(height=3000):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": 3,
            "storey": {"height": height, "height_source": "explicit", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": height, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [], "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    def add_column(doc, column_id="new-K-1", **extra):
        edited = copy.deepcopy(doc)
        edited.setdefault("columns", []).append({"id": column_id, "center": [3200, 3600], "width": 600, "depth": 600, "manual": True, **extra})
        return edited

    # 1. 仅放置位置/截面、未输入柱高的新增柱：自动补高记为跟随层高，后续升降高同步
    base = base_plan(3000)
    saved, report = rev.revise(base, add_column(base))
    column = saved["columns"][0]
    check("新增柱未输入高度时自动补高并记为跟随层高",
          (column["id"], column["height"], column.get("height_source"), column.get("manual"),
           any(item["kind"] == "column" and item["action"] == "added" for item in report["revisions"])),
          ("K1", 3000, "storey", True, True))
    messages = []
    plan_storey.apply_storey_height(saved, 2700, source="user", status="confirmed", warnings=messages)
    check("默认新增柱随层高降低同步", saved["columns"][0]["height"], 2700)
    plan_storey.apply_storey_height(saved, 3300, source="user", status="confirmed", warnings=messages)
    check("默认新增柱随层高升高同步", saved["columns"][0]["height"], 3300)

    # 2. 明确指定柱高的新增柱保持人工来源，不随层高变化
    custom_base = base_plan(3000)
    custom_saved, _ = rev.revise(custom_base, add_column(custom_base, height=2400))
    check("明确指定高度的新增柱记为人工来源", (custom_saved["columns"][0]["height"], custom_saved["columns"][0].get("height_source")), (2400, "user"))
    plan_storey.apply_storey_height(custom_saved, 2700, source="user", status="confirmed")
    check("明确指定的异高柱不随层高改变", custom_saved["columns"][0]["height"], 2400)

    # 3. 新增柱与修改层高同时保存：自动补入新层高并保持跟随来源
    same_base = base_plan(3000)
    same_edited = add_column(same_base)
    same_edited["storey"]["height"] = 2700
    same_saved, _ = rev.revise(same_base, same_edited)
    check("新增柱与降高同时保存时补入新层高并保持跟随来源",
          (same_saved["columns"][0]["height"], same_saved["columns"][0].get("height_source")), (2700, "storey"))

    # 4. 新增柱明确高度与降高同时保存：保留指定高度
    custom_same = add_column(base_plan(3000), height=2400)
    custom_same["storey"]["height"] = 2700
    custom_same_saved, _ = rev.revise(base_plan(3000), custom_same)
    check("新增柱明确高度与降高同时保存时保留指定高度",
          (custom_same_saved["columns"][0]["height"], custom_same_saved["columns"][0].get("height_source")), (2400, "user"))


def test_round15_deleted_column_id_reuse():
    section("第十五轮：删除柱后重画不复用旧编号，默认柱高继续跟随层高")
    import copy
    import plan_revise as rev
    import plan_storey

    def base_plan(height=3000, column_ids=("K1",)):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": 3,
            "storey": {"height": height, "height_source": "explicit", "height_status": "confirmed"},
            "review": {"status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": height, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [],
            "columns": [{"id": cid, "center": [1000 + 800 * i, 1000], "width": 300, "depth": 300,
                         "height": height, "height_source": "storey"} for i, cid in enumerate(column_ids)],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    def redraw(doc, remove_ids, **extra):
        edited = copy.deepcopy(doc)
        edited["columns"] = [c for c in edited["columns"] if c["id"] not in remove_ids]
        edited["columns"].append({"id": "new-K-1", "center": [4600, 3200], "width": 600, "depth": 600, "manual": True, **extra})
        return edited

    def selected(plan):
        return next(c for c in plan["columns"] if c["center"] == [4600, 3200])

    # 1. 删除最大号柱并同次重画：新柱取得新编号，按新增柱跟随层高，删除与新增分别进修订记录
    base = base_plan(3000)
    saved, report = rev.revise(base, redraw(base, {"K1"}))
    new_col = selected(saved)
    check("删除最大号柱后一次保存重画使用新编号",
          (new_col["id"], [c["id"] for c in saved["columns"]], new_col.get("height_source")),
          ("K2", ["K2"], "storey"))
    check("删除与重画分别进入修订记录",
          (any(x["kind"] == "column" and x["id"] == "K1" and x["action"] == "removed" for x in report["revisions"]),
           any(x["kind"] == "column" and x["id"] == "K2" and x["action"] == "added" for x in report["revisions"])),
          (True, True))
    messages = []
    plan_storey.apply_storey_height(saved, 2700, source="user", status="confirmed", warnings=messages)
    check("重画柱降层高同步", selected(saved)["height"], 2700)
    plan_storey.apply_storey_height(saved, 3300, source="user", status="confirmed", warnings=messages)
    check("重画柱升层高同步", selected(saved)["height"], 3300)

    # 2. 删除非最大号 / 最大号（多柱场景）后重画都不复用旧编号
    base_two = base_plan(3000, ("K1", "K2"))
    nonmax, _ = rev.revise(base_two, redraw(base_two, {"K1"}))
    check("删除非最大号柱后重画不复用旧编号并跟随层高",
          (selected(nonmax)["id"], selected(nonmax).get("height_source"), selected(nonmax)["height"]), ("K3", "storey", 3000))
    maxremoved, _ = rev.revise(base_two, redraw(base_two, {"K2"}))
    check("删除最大号柱（多柱）后重画不复用旧编号并跟随层高",
          (selected(maxremoved)["id"], selected(maxremoved).get("height_source")), ("K3", "storey"))

    # 3. 重画柱明确指定高度：等于旧柱高也必须记为人工来源，升高后保留原高
    equal, _ = rev.revise(base_two, redraw(base_two, {"K2"}, height=3000))
    check("重画柱指定高度等于旧柱高仍记为人工来源",
          (selected(equal)["id"], selected(equal).get("height_source"), selected(equal)["height"]), ("K3", "user", 3000))
    plan_storey.apply_storey_height(equal, 3300, source="user", status="confirmed")
    check("指定同旧高重画柱升高后保留高度", selected(equal)["height"], 3000)
    custom, _ = rev.revise(base_two, redraw(base_two, {"K2"}, height=2400))
    check("重画柱明确指定异高保持人工来源",
          (selected(custom)["id"], selected(custom).get("height_source"), selected(custom)["height"]), ("K3", "user", 2400))

    # 4. 分两次保存（先删后画）与删除重画同次降层高
    base_one = base_plan(3000)
    empty = copy.deepcopy(base_one)
    empty["columns"] = []
    deleted, _ = rev.revise(base_one, empty)
    redrawn, _ = rev.revise(deleted, redraw(deleted, set()))
    check("分两次保存先删后画仍按新增柱跟随层高",
          (selected(redrawn)["id"], selected(redrawn).get("height_source")), ("K1", "storey"))
    combined = redraw(base_one, {"K1"})
    combined["storey"]["height"] = 2700
    combined_saved, _ = rev.revise(base_one, combined)
    check("删除重画与降层高同次保存时补入新层高并跟随",
          (selected(combined_saved)["id"], selected(combined_saved)["height"], selected(combined_saved).get("height_source")),
          ("K2", 2700, "storey"))

    # 5. 墙与门窗同样保留原编号，删除后重画不复用旧编号
    wall_edited = copy.deepcopy(base_one)
    wall_edited["walls"] = [w for w in wall_edited["walls"] if w["id"] != "W4"]
    wall_edited["walls"].append({"id": "new-W-1", "start": [0, 4000], "end": [0, 0], "thickness": 200, "manual": True})
    wall_saved, wall_report = rev.revise(base_one, wall_edited)
    check("删除最大号墙后重画不复用旧编号",
          (any(w["id"] == "W5" for w in wall_saved["walls"]),
           any(x["kind"] == "wall" and x["id"] == "W4" and x["action"] == "removed" for x in wall_report["revisions"]),
           any(x["kind"] == "wall" and x["id"] == "W5" and x["action"] == "added" for x in wall_report["revisions"])),
          (True, True, True))
    door_base = base_plan(3000)
    door_base["openings"] = [{"id": "D1", "wall": "W1", "type": "door", "offset": 1000, "width": 900, "height": 2100, "sill": 0}]
    door_edited = copy.deepcopy(door_base)
    door_edited["openings"] = [{"id": "new-D-1", "wall": "W1", "type": "door", "offset": 2000, "width": 900, "height": 2100, "sill": 0, "manual": True}]
    door_saved, door_report = rev.revise(door_base, door_edited)
    check("删除最大号门后重画不复用旧编号",
          ([o["id"] for o in door_saved["openings"]],
           any(x["kind"] == "opening" and x["id"] == "D1" and x["action"] == "removed" for x in door_report["revisions"]),
           any(x["kind"] == "opening" and x["id"] == "D2" and x["action"] == "added" for x in door_report["revisions"])),
          (["D2"], True, True))



def test_round16_height_source_edge_cases():
    section("第十六轮：缺省高度不误判人工、新增柱保留 storey 来源、墙柱删除重画来源对称")
    import copy
    import plan_revise as rev
    import plan_storey
    import plan_model_pipeline as pmp

    def base_plan(height=3000):
        corners = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": 3,
            "storey": {"height": height, "height_source": "explicit", "height_status": "confirmed"},
            "review": {"status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": height, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [],
            "columns": [{"id": "K1", "center": [1000, 1000], "width": 300, "depth": 300,
                         "height": height, "height_source": "storey"}],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], "area_m2": 22.04}],
        }

    # 1. 已有柱/墙/洞口省略 height（或同时省略来源）时按原平面继承，不误判为人工改高
    base = base_plan(3000)
    edited = copy.deepcopy(base)
    edited["columns"][0]["center"] = [1200, 1200]
    edited["columns"][0].pop("height")
    edited["columns"][0].pop("height_source")
    saved, report = rev.revise(base, edited)
    col = saved["columns"][0]
    check("已有柱省略高度不被误判人工改高",
          (col["height"], col.get("height_source"),
           any(x["kind"] == "column" and "高度" in x.get("detail", "") for x in report["revisions"])),
          (3000, "storey", False))
    plan_storey.apply_storey_height(saved, 2700, source="user", status="confirmed")
    check("省略高度的已有柱降层高仍跟随", saved["columns"][0]["height"], 2700)

    edited_wall = copy.deepcopy(base)
    edited_wall["walls"][0]["thickness"] = 250
    edited_wall["walls"][0].pop("height")
    edited_wall["walls"][0].pop("height_source")
    saved_wall, report_wall = rev.revise(base, edited_wall)
    w1 = next(w for w in saved_wall["walls"] if w["id"] == "W1")
    check("已有墙省略高度不被误判人工改高",
          (w1["height"], w1.get("height_source"),
           any(x["kind"] == "wall" and "高度" in x.get("detail", "") for x in report_wall["revisions"])),
          (3000, "storey", False))
    plan_storey.apply_storey_height(saved_wall, 2700, source="user", status="confirmed")
    w1 = next(w for w in saved_wall["walls"] if w["id"] == "W1")
    check("省略高度的已有墙降层高仍跟随", w1["height"], 2700)

    user_base = base_plan(3000)
    user_base["walls"][0].update(height=2400, height_source="user")
    user_base["columns"][0].update(height=2400, height_source="user")
    user_edited = copy.deepcopy(user_base)
    user_edited["walls"][0]["thickness"] = 250
    user_edited["walls"][0].pop("height")
    user_edited["walls"][0].pop("height_source")
    user_edited["columns"][0]["center"] = [1200, 1200]
    user_edited["columns"][0].pop("height")
    user_edited["columns"][0].pop("height_source")
    user_saved, _ = rev.revise(user_base, user_edited)
    uw1 = next(w for w in user_saved["walls"] if w["id"] == "W1")
    uk1 = user_saved["columns"][0]
    check("省略高度的已有异高墙柱保留原高度与人工来源",
          ((uw1["height"], uw1.get("height_source")), (uk1["height"], uk1.get("height_source"))),
          ((2400, "user"), (2400, "user")))

    open_base = base_plan(3000)
    open_base["openings"] = [{"id": "C1", "wall": "W1", "type": "window", "offset": 700, "width": 1000,
                              "sill": 900, "height": 1500}]
    open_edited = copy.deepcopy(open_base)
    open_edited["openings"][0]["width"] = 1200
    open_edited["openings"][0].pop("height")
    open_edited["openings"][0].pop("sill")
    open_saved, open_report = rev.revise(open_base, open_edited)
    c1 = open_saved["openings"][0]
    check("已有洞口省略高度窗台不被误判人工改高且保留原尺寸",
          (c1["height"], c1["sill"], c1.get("height_source"), c1.get("sill_source"),
           any(x["kind"] == "opening" and "高" in x.get("detail", "") for x in open_report["revisions"])),
          (1500, 900, None, None, False))

    storey_edited = copy.deepcopy(base)
    storey_edited["storey"]["height"] = 2700
    storey_edited["walls"][0].pop("height")
    storey_edited["walls"][0].pop("height_source")
    storey_edited["columns"][0].pop("height")
    storey_edited["columns"][0].pop("height_source")
    storey_saved, _ = rev.revise(base, storey_edited)
    sw1 = next(w for w in storey_saved["walls"] if w["id"] == "W1")
    sk1 = storey_saved["columns"][0]
    check("省略高度的已有墙柱与降层高同次保存仍跟随新层高",
          ((sw1["height"], sw1.get("height_source")), (sk1["height"], sk1.get("height_source"))),
          ((2700, "storey"), (2700, "storey")))

    height_base = base_plan(3000)
    height_edited = copy.deepcopy(height_base)
    height_edited["walls"][0]["height"] = 2400
    height_saved, height_report = rev.revise(height_base, height_edited)
    hw1 = next(w for w in height_saved["walls"] if w["id"] == "W1")
    check("已有墙改高记录修订并标人工来源",
          (hw1["height"], hw1.get("height_source"),
           any(x["kind"] == "wall" and x["id"] == "W1" and "高度 3000 → 2400" in x.get("detail", "") for x in height_report["revisions"])),
          (2400, "user", True))

    # 2. 新增柱自带 height_source=storey 时保留跟随来源，不强行改成 user
    new_col_base = base_plan(3000)
    new_col_edited = copy.deepcopy(new_col_base)
    new_col_edited["columns"].append({"id": "new-K-1", "center": [3200, 3600], "width": 600, "depth": 600,
                                      "height": 3000, "height_source": "storey", "manual": True})
    new_col_saved, _ = rev.revise(new_col_base, new_col_edited)
    added = next(c for c in new_col_saved["columns"] if c["center"] == [3200, 3600])
    check("新增柱自带 storey 来源不被改成人工来源",
          (added["id"], added["height"], added.get("height_source")), ("K2", 3000, "storey"))
    plan_storey.apply_storey_height(new_col_saved, 2700, source="user", status="confirmed")
    added = next(c for c in new_col_saved["columns"] if c["center"] == [3200, 3600])
    check("新增柱 storey 来源后续降层高跟随", added["height"], 2700)

    same_edited = copy.deepcopy(new_col_base)
    same_edited["columns"].append({"id": "new-K-1", "center": [3200, 3600], "width": 600, "depth": 600,
                                   "height": 3000, "height_source": "storey", "manual": True})
    same_edited["storey"]["height"] = 2700
    same_saved, _ = rev.revise(new_col_base, same_edited)
    same_added = next(c for c in same_saved["columns"] if c["center"] == [3200, 3600])
    check("新增柱 storey 来源与降层高同次保存时跟随新层高",
          (same_added["height"], same_added.get("height_source")), (2700, "storey"))

    # 3. 删除重画墙：未传高度自动补高记 storey，显式传高度记 user，自带 storey 保留跟随
    wall_base = base_plan(3000)

    def redraw_wall(**extra):
        edited_doc = copy.deepcopy(wall_base)
        edited_doc["walls"] = [w for w in edited_doc["walls"] if w["id"] != "W4"]
        edited_doc["walls"].append({"id": "new-W-1", "start": [0, 4000], "end": [0, 0], "thickness": 200, "manual": True, **extra})
        return edited_doc

    wall_saved, _ = rev.revise(wall_base, redraw_wall())
    w5 = next(w for w in wall_saved["walls"] if w["id"] == "W5")
    check("删除重画墙未传高度自动补高并记为跟随来源", (w5["height"], w5.get("height_source")), (3000, "storey"))
    plan_storey.apply_storey_height(wall_saved, 2700, source="user", status="confirmed")
    w5 = next(w for w in wall_saved["walls"] if w["id"] == "W5")
    check("重画墙跟随来源降层高同步", w5["height"], 2700)
    mismatch = copy.deepcopy(wall_saved)
    next(w for w in mismatch["walls"] if w["id"] == "W5")["height"] = 3000
    _, _, blockers, _ = pmp.prepare_source(mismatch)
    check("重画墙 storey 来源与层高不一致时验收拦截",
          any("W5" in item and "与层高 2700 mm 不一致" in item for item in blockers), True)

    explicit_saved, _ = rev.revise(wall_base, redraw_wall(height=3000))
    w5 = next(w for w in explicit_saved["walls"] if w["id"] == "W5")
    check("删除重画墙明确指定高度记为人工来源", (w5["height"], w5.get("height_source")), (3000, "user"))
    plan_storey.apply_storey_height(explicit_saved, 2700, source="user", status="confirmed")
    w5 = next(w for w in explicit_saved["walls"] if w["id"] == "W5")
    check("明确指定高度的重画墙降层高保留原高", w5["height"], 3000)

    storey_wall_saved, _ = rev.revise(wall_base, redraw_wall(height=3000, height_source="storey"))
    w5 = next(w for w in storey_wall_saved["walls"] if w["id"] == "W5")
    check("重画墙自带 storey 来源保留跟随", (w5["height"], w5.get("height_source")), (3000, "storey"))
    plan_storey.apply_storey_height(storey_wall_saved, 2700, source="user", status="confirmed")
    w5 = next(w for w in storey_wall_saved["walls"] if w["id"] == "W5")
    check("重画墙 storey 来源降层高同步", w5["height"], 2700)

    same_wall_edited = redraw_wall(height=3000, height_source="storey")
    same_wall_edited["storey"]["height"] = 2700
    same_wall_saved, _ = rev.revise(wall_base, same_wall_edited)
    w5 = next(w for w in same_wall_saved["walls"] if w["id"] == "W5")
    check("重画墙 storey 来源与降层高同次保存时跟随新层高",
          (w5["height"], w5.get("height_source")), (2700, "storey"))

    # 4. 已有 user 异高墙柱显式重置为 storey 来源：不被改回 user，后续随层高同步
    reset_base = base_plan(3000)
    reset_base["walls"][0].update(height=2400, height_source="user")
    reset_base["columns"][0].update(height=2400, height_source="user")
    reset_edited = copy.deepcopy(reset_base)
    reset_edited["walls"][0].update(height=3000, height_source="storey")
    reset_edited["columns"][0].update(height=3000, height_source="storey")
    reset_saved, _ = rev.revise(reset_base, reset_edited)
    rw1 = next(w for w in reset_saved["walls"] if w["id"] == "W1")
    rk1 = reset_saved["columns"][0]
    check("已有异高墙柱显式重置为 storey 来源不被改回人工",
          ((rw1["height"], rw1.get("height_source")), (rk1["height"], rk1.get("height_source"))),
          ((3000, "storey"), (3000, "storey")))
    plan_storey.apply_storey_height(reset_saved, 2700, source="user", status="confirmed")
    rw1 = next(w for w in reset_saved["walls"] if w["id"] == "W1")
    rk1 = reset_saved["columns"][0]
    check("重置为 storey 来源的墙柱后续降层高同步", (rw1["height"], rk1["height"]), (2700, 2700))

    reset_same = copy.deepcopy(reset_base)
    reset_same["walls"][0].update(height=3000, height_source="storey")
    reset_same["columns"][0].update(height=3000, height_source="storey")
    reset_same["storey"]["height"] = 2700
    reset_same_saved, _ = rev.revise(reset_base, reset_same)
    rsw1 = next(w for w in reset_same_saved["walls"] if w["id"] == "W1")
    rsk1 = reset_same_saved["columns"][0]
    check("重置为 storey 来源与降层高同次保存时跟随新层高",
          ((rsw1["height"], rsw1.get("height_source")), (rsk1["height"], rsk1.get("height_source"))),
          ((2700, "storey"), (2700, "storey")))



def test_round17_redraw_opening_and_source_reset():
    section("第十七轮：原位重画墙门不误报漏门、重置跟随来源清除旧独立高度")
    import copy
    from unittest import mock
    import plan_original_check
    import plan_revise as rev
    import plan_model_pipeline as pmp

    # 1. 原位重画墙与门：墙编号 W11→W12、门编号 D8→D9，位置尺寸完全一致时允许配对
    baseline = {
        "walls": [{"id": "W11", "start": [6600, 3480], "end": [11280, 3480], "thickness": 120, "height": 3000}],
        "openings": [{"id": "D8", "type": "door", "wall": "W11", "offset": 3000, "width": 900, "height": 2100, "sill": 0, "style": "swing"}],
    }
    base_plan = {
        "schema": "design-agent/plan@1",
        "source": {"file": str(Path(__file__).resolve()), "frame": "frame-1"},
        "walls": [{"id": "W11", "start": [6600, 3480], "end": [11280, 3480], "thickness": 120, "height": 3000}],
        "openings": [{"id": "D8", "type": "door", "wall": "W11", "offset": 3000, "width": 900, "height": 2100, "sill": 0, "style": "swing"}],
        "rooms": [],
    }

    def make_plan(wall_id="W12", opening_id="D9", wall_start=None, wall_end=None, thickness=120, offset=3000,
                  include_opening=True, duplicate_wall=False, keep_old_wall=False):
        plan = copy.deepcopy(base_plan)
        wall = {"id": wall_id, "start": wall_start or [6600, 3480], "end": wall_end or [11280, 3480],
                "thickness": thickness, "height": 3000}
        plan["walls"] = [wall]
        if keep_old_wall:
            plan["walls"].append({"id": "W11", "start": [6600, 3480], "end": [11280, 3480], "thickness": 120, "height": 3000})
        if duplicate_wall:
            plan["walls"].append(dict(wall, id="W13"))
        plan["openings"] = []
        if include_opening:
            plan["openings"].append({"id": opening_id, "type": "door", "wall": wall_id, "offset": offset,
                                     "width": 900, "height": 2100, "sill": 0, "style": "swing"})
        return plan

    with mock.patch.object(plan_original_check, "_extract_baseline", return_value=baseline):
        redraw_pair = plan_original_check.check_plan(make_plan())
        check("原位重画墙门不误报漏门", (redraw_pair["ok"], redraw_pair["status"]), (True, "passed"))
        reversed_wall = plan_original_check.check_plan(make_plan(wall_start=[11280, 3480], wall_end=[6600, 3480], offset=780))
        check("反向绘制的原位重画墙门仍可配对", (reversed_wall["ok"], reversed_wall["status"]), (True, "passed"))
        reversed_shifted = plan_original_check.check_plan(make_plan(wall_start=[11280, 3480], wall_end=[6600, 3480], offset=3000))
        check("反向绘制墙上沿用旧偏移量（实际移位 2220mm）拦截漏门",
              (reversed_shifted["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in reversed_shifted["issues"])),
              (False, True))

        missing = plan_original_check.check_plan(make_plan(include_opening=False))
        check("真正删除门仍拦截漏门",
              (missing["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in missing["issues"])),
              (False, True))
        moved_wall = plan_original_check.check_plan(make_plan(wall_start=[6600, 3680], wall_end=[11280, 3680]))
        check("墙移位后仍拦截漏门",
              (moved_wall["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in moved_wall["issues"])),
              (False, True))
        moved_door = plan_original_check.check_plan(make_plan(offset=2400))
        check("门移位后仍拦截漏门",
              (moved_door["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in moved_door["issues"])),
              (False, True))
        thick_changed = plan_original_check.check_plan(make_plan(thickness=150))
        check("墙厚变化后不按原位重画配对",
              (thick_changed["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in thick_changed["issues"])),
              (False, True))
        ambiguous = plan_original_check.check_plan(make_plan(duplicate_wall=True))
        check("多段重合新墙时不猜测配对",
              (ambiguous["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in ambiguous["issues"])),
              (False, True))
        old_wall_kept = plan_original_check.check_plan(make_plan(keep_old_wall=True))
        check("原墙编号仍在时不按新墙配对",
              (old_wall_kept["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == "D8" for issue in old_wall_kept["issues"])),
              (False, True))

    # 2. 异高墙柱只重置为跟随来源且省略高度：不继承旧独立高度，按目标层高补齐
    def height_plan():
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        return {
            "schema": "design-agent/plan@1", "level": 3,
            "storey": {"height": 3000, "height_source": "explicit", "height_status": "confirmed"},
            "review": {"status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": 3000, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [],
            "columns": [{"id": "K1", "center": [1600, 1300], "width": 300, "depth": 300, "height": 3000, "height_source": "storey"}],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": corners, "area_m2": 12.0}],
        }

    for source in ("storey", "auto", "default"):
        for lowered in (False, True):
            base = height_plan()
            base["walls"][0].update(height=2400, height_source="user")
            base["columns"][0].update(height=2400, height_source="user")
            edited = copy.deepcopy(base)
            if lowered:
                edited["storey"]["height"] = 2700
            edited["walls"][0]["height_source"] = source
            edited["walls"][0].pop("height")
            edited["columns"][0]["height_source"] = source
            edited["columns"][0].pop("height")
            saved, _ = rev.revise(base, edited)
            expected = 2700 if lowered else 3000
            w1, k1 = saved["walls"][0], saved["columns"][0]
            check("仅重置来源省略高度 %s %s" % (source, "降层高" if lowered else "同层高"),
                  (w1["height"], w1.get("height_source"), k1["height"], k1.get("height_source"), pmp.prepare_source(saved)[2]),
                  (expected, "storey", expected, "storey", []))

    base = height_plan()
    base["walls"][0].update(height=2400, height_source="user")
    base["columns"][0].update(height=2400, height_source="user")
    omitted = copy.deepcopy(base)
    omitted["storey"]["height"] = 2700
    for item in (omitted["walls"][0], omitted["columns"][0]):
        item.pop("height")
        item.pop("height_source")
    saved, _ = rev.revise(base, omitted)
    check("高度和来源都省略仍保留人工独立高度",
          (saved["walls"][0]["height"], saved["walls"][0].get("height_source"),
           saved["columns"][0]["height"], saved["columns"][0].get("height_source"), pmp.prepare_source(saved)[2]),
          (2400, "user", 2400, "user", []))

    auto_base = height_plan()
    auto_edited = copy.deepcopy(auto_base)
    auto_edited["storey"]["height"] = 2700
    for item in (auto_edited["walls"][0], auto_edited["columns"][0]):
        item.pop("height")
        item.pop("height_source")
    auto_saved, _ = rev.revise(auto_base, auto_edited)
    check("跟随构件高度和来源都省略仍跟随新层高",
          (auto_saved["walls"][0]["height"], auto_saved["walls"][0].get("height_source"),
           auto_saved["columns"][0]["height"], auto_saved["columns"][0].get("height_source"), pmp.prepare_source(auto_saved)[2]),
          (2700, "storey", 2700, "storey", []))

    for label, given_height in (("原层高", 3000), ("目标层高", 2700)):
        edited = copy.deepcopy(base)
        edited["storey"]["height"] = 2700
        for item in (edited["walls"][0], edited["columns"][0]):
            item["height"] = given_height
            item["height_source"] = "storey"
        saved, _ = rev.revise(base, edited)
        check("重置来源并传入%s仍按跟随处理" % label,
              (saved["walls"][0]["height"], saved["walls"][0].get("height_source"),
               saved["columns"][0]["height"], saved["columns"][0].get("height_source"), pmp.prepare_source(saved)[2]),
              (2700, "storey", 2700, "storey", []))


def test_round18_reversed_wall_opening_offset():
    section("第十八轮：反向绘制墙体洞口偏移量换算（横/竖/斜墙、门/窗/过道、同 ID 墙）")
    import copy
    import math
    from unittest import mock
    import plan_original_check

    # 1. 横墙门、竖墙窗、斜墙过道：反向重画原位通过，未换算偏移量（实际移位）拦截
    cases = [
        ("横墙门", "W11", "W12", [6600, 3480], [11280, 3480], "D8", "D9", "door", 3000, 900, 2100, 0),
        ("竖墙窗", "W2", "W9", [2000, 1000], [2000, 5800], "C1", "C5", "window", 1200, 1500, 1500, 900),
        ("斜墙过道", "W5", "W10", [0, 0], [3000, 4000], "P1", "P3", "passage", 1000, 1200, 2200, 0),
    ]
    for label, old_wid, new_wid, start, end, old_oid, new_oid, kind, orig_off, width, height, sill in cases:
        length = math.hypot(end[0] - start[0], end[1] - start[1])
        rev_off = round(length - orig_off - width, 1)
        baseline = {
            "walls": [{"id": old_wid, "start": start, "end": end, "thickness": 200, "height": 3000}],
            "openings": [{"id": old_oid, "type": kind, "wall": old_wid, "offset": orig_off, "width": width, "height": height, "sill": sill}],
        }
        plan_rev_ok = {
            "schema": "design-agent/plan@1",
            "source": {"file": str(Path(__file__).resolve()), "frame": "frame-1"},
            "walls": [{"id": new_wid, "start": end, "end": start, "thickness": 200, "height": 3000}],
            "openings": [{"id": new_oid, "type": kind, "wall": new_wid, "offset": rev_off, "width": width, "height": height, "sill": sill}],
            "rooms": [],
        }
        plan_rev_bad = copy.deepcopy(plan_rev_ok)
        plan_rev_bad["openings"][0]["offset"] = orig_off
        with mock.patch.object(plan_original_check, "_extract_baseline", return_value=baseline):
            res_ok = plan_original_check.check_plan(plan_rev_ok)
            check("%s反向原位重画通过" % label, (res_ok["ok"], res_ok["status"]), (True, "passed"))
            res_bad = plan_original_check.check_plan(plan_rev_bad)
            check("%s反向沿用旧偏移（移位）拦截" % label,
                  (res_bad["ok"], any(issue["kind"] == "missing_opening" and issue["opening_id"] == old_oid for issue in res_bad["issues"])),
                  (False, True))

    # 2. 同 ID 洞口挂在反向墙（原地起止点互换或重画新墙）：原位通过、移位拦截
    baseline_same = {
        "walls": [{"id": "W11", "start": [6600, 3480], "end": [11280, 3480], "thickness": 120, "height": 3000}],
        "openings": [{"id": "D8", "type": "door", "wall": "W11", "offset": 3000, "width": 900, "height": 2100, "sill": 0}],
    }
    for label, wall_id in (("原墙原地反向", "W11"), ("重画新墙反向保留原门号", "W12")):
        same_ok = {
            "schema": "design-agent/plan@1",
            "source": {"file": str(Path(__file__).resolve()), "frame": "frame-1"},
            "walls": [{"id": wall_id, "start": [11280, 3480], "end": [6600, 3480], "thickness": 120, "height": 3000}],
            "openings": [{"id": "D8", "type": "door", "wall": wall_id, "offset": 780, "width": 900, "height": 2100, "sill": 0}],
            "rooms": [],
        }
        same_shifted = copy.deepcopy(same_ok)
        same_shifted["openings"][0]["offset"] = 3000
        with mock.patch.object(plan_original_check, "_extract_baseline", return_value=baseline_same):
            res_ok = plan_original_check.check_plan(same_ok)
            check("%s同 ID 洞口原位无差异" % label, (res_ok["ok"], res_ok["issues"]), (True, []))
            res_shifted = plan_original_check.check_plan(same_shifted)
            check("%s同 ID 洞口移位拦截" % label,
                  (res_shifted["ok"], any(issue["kind"] == "opening_changed" and issue["opening_id"] == "D8" for issue in res_shifted["issues"])),
                  (False, True))


def test_round19_opening_one_to_one_matching():
    section("第十九轮：洞口一对一独立核对（删门移邻门拦截、补回新门通过、顺序无关）")
    import copy
    import itertools
    from unittest import mock
    import plan_original_check

    wall = {"id": "W1", "start": [0, 0], "end": [8000, 0], "thickness": 200, "height": 3000}
    d4 = {"id": "D4", "type": "door", "wall": "W1", "offset": 1000, "width": 900, "height": 2100, "sill": 0}
    d5 = {"id": "D5", "type": "door", "wall": "W1", "offset": 3000, "width": 900, "height": 2100, "sill": 0}
    d6 = {"id": "D6", "type": "door", "wall": "W1", "offset": 5000, "width": 900, "height": 2100, "sill": 0}

    def run_check(base_ops, plan_ops, *, confirmed=True, walls=None):
        baseline = {"walls": [wall], "openings": copy.deepcopy(base_ops)}
        plan = {
            "schema": "design-agent/plan@1",
            "source": {"file": str(Path(__file__).resolve()), "frame": "frame-1"},
            "review": {"status": "confirmed"} if confirmed else {},
            "walls": copy.deepcopy(walls or [wall]),
            "openings": copy.deepcopy(plan_ops),
            "rooms": [],
        }
        with mock.patch.object(plan_original_check, "_extract_baseline", return_value=baseline):
            return plan_original_check.check_plan(plan)

    # 1. 删 D4 并将 D5 移到原 D4 位置：无论基线顺序如何都拦截漏门，核对证据数不超过实际洞口数
    moved_d5 = dict(d5, offset=1000, manual=True)
    for order_label, base_ops in (("正序 [D4,D5]", [d4, d5]), ("反序 [D5,D4]", [d5, d4])):
        res = run_check(base_ops, [moved_d5], confirmed=True)
        check("删 D4 移 D5 占位拦截漏门（%s）" % order_label,
              (res["ok"], len(res["evidence"]), any(i["kind"] == "missing_opening" for i in res["issues"])),
              (False, 1, True))

    # 2. 补回新门在 D5 原位（或 D4 原位）：所有基线/平面排列顺序均正常通过
    restored_d7 = {"id": "D7", "type": "door", "wall": "W1", "offset": 3000, "width": 900, "height": 2100, "sill": 0, "manual": True}
    all_restored_ok = all(
        run_check(list(bo), list(po), confirmed=True)["ok"]
        for bo in itertools.permutations([d4, d5])
        for po in itertools.permutations([moved_d5, restored_d7])
    )
    check("删 D4 移 D5 并在空位补回 D7：全部排列顺序通过", all_restored_ok, True)

    # 3. 同墙三门链式移位漏一门：全部 12 组（3!×2!）基线/平面顺序互换结果一致且全部拦截
    chain_plan = [dict(d5, offset=1000, manual=True), dict(d6, offset=3000, manual=True)]
    chain_results = [
        (r["ok"], len(r["evidence"]), sum(1 for i in r["issues"] if i["kind"] == "missing_opening"))
        for bo in itertools.permutations([d4, d5, d6])
        for po in itertools.permutations(chain_plan)
        for r in (run_check(list(bo), list(po), confirmed=True),)
    ]
    check("三门链式移位漏一门：12 组顺序互换全部一致拦截",
          all(item == (False, 2, 1) for item in chain_results), True)

    # 4. 三门链式移位后在末位补回新门 D7：所有顺序通过
    chain_restored = chain_plan + [{"id": "D7", "type": "door", "wall": "W1", "offset": 5000, "width": 900, "height": 2100, "sill": 0, "manual": True}]
    check("三门链式移位补回新门 D7：通过且证据数=3",
          all((r["ok"], len(r["evidence"])) == (True, 3)
              for bo in ([d4, d5, d6], [d6, d5, d4])
              for po in ([chain_restored[0], chain_restored[1], chain_restored[2]], list(reversed(chain_restored)))
              for r in (run_check(bo, po, confirmed=True),)),
          True)

    # 5. 未删门、两门同时人工右移（D4→3000 占原 D5 位，D5→5000）：confirmed 通过、未确认拦截
    both_shifted = [dict(d4, offset=3000, manual=True), dict(d5, offset=5000, manual=True)]
    res_shifted_confirmed = run_check([d4, d5], both_shifted, confirmed=True)
    check("两门同时人工移位（已确认）不误报漏门",
          (res_shifted_confirmed["ok"], len(res_shifted_confirmed["evidence"]),
           any(i["kind"] == "missing_opening" for i in res_shifted_confirmed["issues"])),
          (True, 2, False))
    res_shifted_unconfirmed = run_check([d4, d5], [dict(d4, offset=3000), dict(d5, offset=5000)], confirmed=False)
    check("两门同时未确认移位仍拦截",
          (res_shifted_unconfirmed["ok"], sum(1 for i in res_shifted_unconfirmed["issues"] if i["kind"] == "opening_changed")),
          (False, 2))

    # 6. 反向重画墙 + 多门漏一门拦截、补回通过
    rev_wall = [{"id": "W9", "start": [8000, 0], "end": [0, 0], "thickness": 200, "height": 3000}]
    # W1(len=8000): D4@1000(w=900) -> rev offset 6100; D5@3000(w=900) -> rev offset 4100
    rev_missing = run_check([d4, d5], [dict(d5, wall="W9", offset=6100, manual=True)], confirmed=True, walls=rev_wall)
    check("反向重画墙上删 D4 移 D5 占位仍拦截漏门",
          (rev_missing["ok"], len(rev_missing["evidence"]), any(i["kind"] == "missing_opening" for i in rev_missing["issues"])),
          (False, 1, True))
    rev_restored = run_check(
        [d4, d5],
        [dict(d5, wall="W9", offset=6100, manual=True), {"id": "D7", "type": "door", "wall": "W9", "offset": 4100, "width": 900, "height": 2100, "sill": 0, "manual": True}],
        confirmed=True,
        walls=rev_wall,
    )
    check("反向重画墙上补回新门后正常通过", (rev_restored["ok"], len(rev_restored["evidence"])), (True, 2))


def test_round21_multifloor_budget_sync_and_delivery():
    section("第二十一轮：整楼限额预算汇总、精修同步上层标高、分楼层交付过期判定")
    import copy
    import hashlib
    import json
    import tempfile
    import plan_budget
    import plan_calibrate
    import plan_model_pipeline as pmp
    import plan_quantity as pq
    import plan_storey
    import project_change
    import project_delivery

    # 1. P1 #1：整楼 building@1 限额预算按全部楼层汇总，空/无效整楼不得按 0 元判满足
    floor1 = bedroom_plan()
    floor1["schema"] = "design-agent/plan@1"
    floor1["level"] = 1
    floor2 = copy.deepcopy(floor1)
    floor2["level"] = 2
    building = {
        "schema": "design-agent/building@1",
        "units": "mm",
        "storey": {"height": 2800},
        "floors": [
            {"level": 1, "name": "首层", "elevation": 0.0, "height": 2800, "plan": floor1},
            {"level": 2, "name": "二层", "elevation": 2800.0, "height": 2800, "plan": floor2},
        ],
    }
    prices = {
        "currency": "CNY",
        "items": [
            {"category": "地面", "code": "F01", "name": "木地板", "basis": "floor_area_all", "waste": 0, "price": 100},
            {"category": "其他", "code": "O01", "name": "垃圾清运", "basis": "lump_sum", "waste": 0, "price": 500},
        ],
        "fees": [],
    }
    single = plan_budget.check_budget(floor1, prices, 2000)
    whole_over = plan_budget.check_budget(building, prices, 2000)
    whole_ok = plan_budget.check_budget(building, prices, 3000)
    check("单层预算总价 = 1200 + 500", (single["status"], single["total"]), ("satisfied", 1700.0))
    check("整楼预算汇总两层工程量（包干项计 1 次）并识别超预算",
          (whole_over["status"], whole_over["satisfied"], whole_over["total"], len(whole_over.get("floors") or [])),
          ("over_budget", False, 2900.0, 2))
    check("整楼预算充足时通过", (whole_ok["status"], whole_ok["satisfied"], whole_ok["total"]), ("satisfied", True, 2900.0))
    empty_b = plan_budget.check_budget({"schema": "design-agent/building@1", "floors": []}, prices, 100000)
    check("空整楼文件不得按 0 元宣称满足预算", (empty_b["status"], empty_b["satisfied"], empty_b["total"]), ("incomplete", False, None))
    empty_p = plan_budget.check_budget({"schema": "design-agent/plan@1", "walls": [], "openings": [], "rooms": []}, prices, 100000)
    check("无有效几何工程量的平面不得按 0 元宣称满足预算", (empty_p["status"], empty_p["satisfied"]), ("incomplete", False))

    # 2. P1 #2：桌面精修同步二层层高回 building.json 时联动三层标高与连续性警告
    def simple_floor(level, h=3000):
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"height": h, "height_source": "explicit", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": h, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [], "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[100, 100], [3900, 100], [3900, 2900], [100, 2900]], "area_m2": 10.64}],
        }

    with tempfile.TemporaryDirectory() as td:
        tdir = Path(td)
        p2 = tdir / "floor2.plan.json"
        bpath = tdir / "building.json"
        bdoc = {
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
            "floors": [
                {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan": simple_floor(1, 3000)},
                {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3000, "plan_path": str(p2), "plan": simple_floor(2, 3000)},
                {"level": 3, "name": "三层", "elevation": 6000.0, "height": 3000, "plan": simple_floor(3, 3000)},
            ],
        }
        bpath.write_text(json.dumps(bdoc, ensure_ascii=False), encoding="utf-8")
        p2.write_text(json.dumps(simple_floor(2, 3300), ensure_ascii=False), encoding="utf-8")
        sync_up = plan_calibrate.sync_floor_into_building(bpath, p2, level=2)
        b_after_up = json.loads(bpath.read_text(encoding="utf-8"))
        elevs_up = [fl["elevation"] for fl in b_after_up["floors"]]
        _, _, blockers_up, _ = pmp.prepare_source(b_after_up)
        check("精修升二层层高至 3300 同步三层标高至 6300 且无冲突",
              (sync_up["synced"], sync_up["heights_changed"], elevs_up, sync_up["conflicts"], blockers_up),
              (True, True, [0.0, 3000.0, 6300.0], [], []))

        p2.write_text(json.dumps(simple_floor(2, 2700), ensure_ascii=False), encoding="utf-8")
        sync_dn = plan_calibrate.sync_floor_into_building(bpath, p2, level=2)
        b_after_dn = json.loads(bpath.read_text(encoding="utf-8"))
        elevs_dn = [fl["elevation"] for fl in b_after_dn["floors"]]
        check("精修降二层层高至 2700 同步三层标高至 5700 且无冲突",
              (elevs_dn, sync_dn["conflicts"]), ([0.0, 3000.0, 5700.0], []))

        # 三层标高为立面校准来源时保留 6000 并写入冲突告警；二层改回 3000 后自动清除告警
        b_after_dn["floors"][2]["elevation"] = 6000.0
        b_after_dn["floors"][2]["elevation_source"] = "elevation"
        bpath.write_text(json.dumps(b_after_dn, ensure_ascii=False), encoding="utf-8")
        p2.write_text(json.dumps(simple_floor(2, 3300), ensure_ascii=False), encoding="utf-8")
        sync_conf = plan_calibrate.sync_floor_into_building(bpath, p2, level=2)
        b_conf = json.loads(bpath.read_text(encoding="utf-8"))
        check("三层立面校准标高保留并报连续性冲突",
              (b_conf["floors"][2]["elevation"], len(sync_conf["conflicts"]) > 0,
               any(plan_storey.is_elevation_conflict_warning(w) for w in b_conf.get("warnings") or [])),
              (6000.0, True, True))
        p2.write_text(json.dumps(simple_floor(2, 3000), ensure_ascii=False), encoding="utf-8")
        sync_clear = plan_calibrate.sync_floor_into_building(bpath, p2, level=2)
        b_clear = json.loads(bpath.read_text(encoding="utf-8"))
        check("二层改回 3000 后清除动态连续性冲突告警",
              (sync_clear["conflicts"], any(plan_storey.is_elevation_conflict_warning(w) for w in b_clear.get("warnings") or [])),
              ([], False))

    # 3. P1 #3：仅修改二层时，一层工程量不再被误判为过期（含旧版 manifest 兜底）
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        plans_dir = root / ".design-agent" / "plans" / "build-1"
        plans_dir.mkdir(parents=True)
        rep_dir = root / ".design-agent" / "report"
        rep_dir.mkdir(parents=True)
        f1_path = plans_dir / "floor1.plan.json"
        f2_path = plans_dir / "floor2.plan.json"
        b_path = plans_dir / "demo.building.json"
        prof_path = rep_dir / "project.json"
        f1_doc, f2_doc = simple_floor(1, 3000), simple_floor(2, 3000)
        f1_path.write_text(json.dumps(f1_doc, ensure_ascii=False), encoding="utf-8")
        f2_path.write_text(json.dumps(f2_doc, ensure_ascii=False), encoding="utf-8")
        b_doc = {
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
            "floors": [
                {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan_path": str(f1_path), "plan": f1_doc},
                {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3000, "plan_path": str(f2_path), "plan": f2_doc},
            ],
        }
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")
        prof_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "plan_file": str(f1_path),
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")

        def write_qty(out_path, src_path, src_doc):
            res = pq.compute(src_doc)
            out_path.write_text(json.dumps({
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(src_path.resolve()), "planSha256": hashlib.sha256(src_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
                "quote": None,
            }, ensure_ascii=False), encoding="utf-8")

        q1 = rep_dir / "quantity.json"
        q2 = rep_dir / "quantity_f2.json"
        qb = rep_dir / "quantity_building.json"
        write_qty(q1, f1_path, f1_doc)
        write_qty(q2, f2_path, f2_doc)
        write_qty(qb, b_path, b_doc)

        applied = project_change.apply_change(root, prof_path, {"storey_height_mm": 3300, "level": 2}, version_id="v-f2")
        stale_set = set(applied.get("stale") or [])
        check("仅改二层时一层工程量不进 stale，二层与整楼工程量进 stale",
              (applied["ok"],
               ".design-agent/report/quantity.json" not in stale_set,
               ".design-agent/report/quantity_f2.json" in stale_set,
               ".design-agent/report/quantity_building.json" in stale_set),
              (True, True, True, True))

        # 即使历史版本清单里曾把一层工程量标入 stale，重算后内容哈希未变也不得再误判过期
        m_path = root / ".design-agent" / "versions" / "v-f2" / "manifest.json"
        manifest = json.loads(m_path.read_text(encoding="utf-8"))
        manifest["stale"].append(".design-agent/report/quantity.json")
        manifest["stale_details"].append({
            "path": ".design-agent/report/quantity.json",
            "kind": "quantity",
            "sha256": hashlib.sha256(q1.read_bytes()).hexdigest(),
        })
        m_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        write_qty(q1, f1_path, f1_doc)
        f1_sha = hashlib.sha256(f1_path.read_bytes()).hexdigest()
        stale_items = project_delivery._stale_from_versions(root, f1_path, f1_sha)
        stale_paths = {item["path"] for item in stale_items}
        check("仅改二层且重算一层工程量后不误判一层过期（二层/整楼仍判过期）",
              (".design-agent/report/quantity.json" not in stale_paths,
               ".design-agent/report/quantity_f2.json" in stale_paths,
               ".design-agent/report/quantity_building.json" in stale_paths),
              (True, True, True))

        # 改一层层高时，一层工程量在未重算前必须仍被判定过期
        applied_f1 = project_change.apply_change(root, prof_path, {"storey_height_mm": 2700, "level": 1}, version_id="v-f1")
        f1_sha_new = hashlib.sha256(f1_path.read_bytes()).hexdigest()
        stale_after_f1 = {item["path"] for item in project_delivery._stale_from_versions(root, f1_path, f1_sha_new)}
        check("修改一层层高后未重算的一层工程量仍拦截过期",
              (applied_f1["ok"], ".design-agent/report/quantity.json" in stale_after_f1),
              (True, True))


def test_round22_partial_empty_budget_sync_conflict_and_xlsx_meta():
    section("第二十二轮：漏层预算拦截、整楼不覆盖异层高、精修参数冲突拦截、Excel _version 识别")
    import copy
    import json
    import tempfile
    import plan_budget
    import plan_calibrate
    import plan_quantity as pq
    import project_change
    import project_delivery

    def make_floor(level, h=3000):
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"height": h, "height_source": "explicit", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": h, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [], "columns": [],
            "rooms": [{"id": "R1", "name": "卧室", "polygon": corners, "area_m2": 12.0}],
        }

    prices = {
        "currency": "CNY",
        "items": [
            {"category": "墙面", "code": "W01", "name": "乳胶漆", "basis": "wall_area_dry", "waste": 0, "price": 100},
        ],
        "fees": [],
    }

    # 1. P1 #1：三层整楼中二层数据为空时，不得按剩余两层金额判满足预算
    empty_f2 = {"schema": "design-agent/plan@1", "units": "mm", "level": 2, "storey": {"height": 3000}, "walls": [], "openings": [], "rooms": []}
    partial_empty = {
        "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
        "floors": [
            {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan": make_floor(1, 3000)},
            {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3000, "plan": empty_f2},
            {"level": 3, "name": "三层", "elevation": 6000.0, "height": 3000, "plan": make_floor(3, 3000)},
        ],
    }
    res_empty = plan_budget.check_budget(partial_empty, prices, 999999)
    check("部分楼层为空时不得判满足预算且指出空层号",
          (res_empty["status"], res_empty["satisfied"], res_empty["total"],
           any("第 2 层" in item for item in res_empty["missing"])),
          ("incomplete", False, None, True))

    # 2. P1 #2：整楼不同楼层（1F=3000, 2F=3300）即使传入单一 storey_height 也不覆盖各层层高
    diff_heights = {
        "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
        "floors": [
            {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan": make_floor(1, 3000)},
            {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3300, "plan": make_floor(2, 3300)},
        ],
    }
    q_direct = pq.compute(diff_heights)
    q_with_override = pq.compute(diff_heights, storey_height=3000, height_status="confirmed", height_source="user")
    check("整楼不同楼层层高不被单一 storey_height 覆盖",
          (q_direct["quantities"]["wall_area_dry"], q_with_override["quantities"]["wall_area_dry"],
           q_with_override["parameters"]["per_floor_heights"]),
          (q_direct["quantities"]["wall_area_dry"], q_direct["quantities"]["wall_area_dry"], {"1": 3000, "2": 3300}))
    check("二层 3300 墙面面积大于一层 3000",
          q_with_override["floors"][1]["quantities"]["wall_area_dry"] > q_with_override["floors"][0]["quantities"]["wall_area_dry"],
          True)

    # 3. P2 #3：sync_floor_into_building 遇到路径与楼层号冲突时拒绝写入，绝不同时改写两层
    with tempfile.TemporaryDirectory() as td:
        tdir = Path(td)
        p1 = tdir / "floor1.plan.json"
        p2 = tdir / "floor2.plan.json"
        p_other = tdir / "other.plan.json"
        bpath = tdir / "demo.building.json"
        f1, f2 = make_floor(1, 3000), make_floor(2, 3000)
        p1.write_text(json.dumps(make_floor(1, 3600)), encoding="utf-8")
        p2.write_text(json.dumps(f2), encoding="utf-8")
        p_other.write_text(json.dumps(make_floor(2, 3600)), encoding="utf-8")
        bdoc = {
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
            "floors": [
                {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan_path": str(p1), "plan": f1},
                {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3000, "plan_path": str(p2), "plan": f2},
            ],
        }
        before_bytes = json.dumps(bdoc, ensure_ascii=False)
        bpath.write_text(before_bytes, encoding="utf-8")
        rejected_conflict = False
        try:
            plan_calibrate.sync_floor_into_building(bpath, p1, level=2)
        except ValueError:
            rejected_conflict = True
        check("路径属 1 层但 level=2 冲突时拒绝写入且原文件不动",
              (rejected_conflict, bpath.read_text(encoding="utf-8") == before_bytes), (True, True))

        rejected_unbound = False
        try:
            plan_calibrate.sync_floor_into_building(bpath, p_other, level=2)
        except ValueError:
            rejected_unbound = True
        check("目标层已绑定其他平面路径时拒绝覆盖",
              (rejected_unbound, bpath.read_text(encoding="utf-8") == before_bytes), (True, True))

    # 4. P2 #4：Excel 报价单隐藏表 _version 被 project_change 正确识别，改二层时不误报一层 quote.xlsx 过期
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        plans_dir = root / ".design-agent" / "plans" / "build-1"
        plans_dir.mkdir(parents=True)
        rep_dir = root / ".design-agent" / "report"
        rep_dir.mkdir(parents=True)
        f1_path = plans_dir / "floor1.plan.json"
        f2_path = plans_dir / "floor2.plan.json"
        b_path = plans_dir / "demo.building.json"
        prof_path = rep_dir / "project.json"
        f1_doc, f2_doc = make_floor(1, 3000), make_floor(2, 3000)
        f1_path.write_text(json.dumps(f1_doc, ensure_ascii=False), encoding="utf-8")
        f2_path.write_text(json.dumps(f2_doc, ensure_ascii=False), encoding="utf-8")
        b_doc = {
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000},
            "floors": [
                {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan_path": str(f1_path), "plan": f1_doc},
                {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3000, "plan_path": str(f2_path), "plan": f2_doc},
            ],
        }
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")
        prof_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "plan_file": str(f1_path),
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")

        q1_xlsx = rep_dir / "quote.xlsx"
        q2_xlsx = rep_dir / "quote_f2.xlsx"
        qb_xlsx = rep_dir / "quote_building.xlsx"
        r1 = pq.compute(f1_doc)
        pq.write_xlsx(q1_xlsx, f1_path, r1, pq.price(r1, prices))
        r2 = pq.compute(f2_doc)
        pq.write_xlsx(q2_xlsx, f2_path, r2, pq.price(r2, prices))
        rb = pq.compute(b_doc)
        pq.write_xlsx(qb_xlsx, b_path, rb, pq.price(rb, prices))

        applied = project_change.apply_change(root, prof_path, {"storey_height_mm": 3300, "level": 2}, version_id="v-xlsx-f2")
        stale_set = set(applied.get("stale") or [])
        delivery_stale = {item["path"] for item in project_delivery._stale_from_versions(root, f1_path, None)}
        check("Excel _version 识别一致：仅改二层时一层 quote.xlsx 不标过期，二层与整楼 quote.xlsx 标过期",
              (applied["ok"],
               ".design-agent/report/quote.xlsx" not in stale_set,
               ".design-agent/report/quote_f2.xlsx" in stale_set,
               ".design-agent/report/quote_building.xlsx" in stale_set,
               ".design-agent/report/quote.xlsx" not in delivery_stale),
              (True, True, True, True, True))


def test_round23_multifloor_report_and_delivery_unification():
    section("第二十三轮：多楼层跨入口口径统一（整楼/分楼层工程量、报价、网页汇报与交付验收协同）")
    import hashlib
    import json
    import shutil
    import tempfile
    import time
    import build_web_report
    import pipeline_status as ps
    import plan_quantity as pq
    import project_change
    import project_delivery

    def make_floor(level, h=3000):
        corners = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"height": h, "height_source": "user", "height_status": "confirmed"},
            "walls": [{"id": "W%d" % (i + 1), "start": pt, "end": corners[(i + 1) % 4],
                       "thickness": 200, "height": h, "height_source": "storey"} for i, pt in enumerate(corners)],
            "openings": [], "columns": [],
            "rooms": [{"id": "R1", "name": "卧室" if level == 1 else "书房", "polygon": corners, "area_m2": 12.0}],
        }

    prices = {
        "currency": "CNY",
        "items": [
            {"category": "墙面", "code": "W01", "name": "乳胶漆", "basis": "wall_area_dry", "waste": 0, "price": 100},
        ],
        "fees": [],
    }

    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        plans_dir = root / ".design-agent" / "plans" / "build-1"
        plans_dir.mkdir(parents=True)
        rep_dir = root / ".design-agent" / "report"
        rep_dir.mkdir(parents=True)
        f1_path = plans_dir / "floor1.plan.json"
        f2_path = plans_dir / "floor2.plan.json"
        b_path = plans_dir / "demo.building.json"
        prof_path = rep_dir / "project.json"

        f1_doc, f2_doc = make_floor(1, 3000), make_floor(2, 3300)
        f1_path.write_text(json.dumps(f1_doc, ensure_ascii=False), encoding="utf-8")
        f2_path.write_text(json.dumps(f2_doc, ensure_ascii=False), encoding="utf-8")
        b_doc = {
            "schema": "design-agent/building@1", "units": "mm", "storey": {"height": 3000, "per_floor": {"1": 3000, "2": 3300}},
            "floors": [
                {"level": 1, "name": "首层", "elevation": 0.0, "height": 3000, "plan_path": str(f1_path), "plan": f1_doc},
                {"level": 2, "name": "二层", "elevation": 3000.0, "height": 3300, "plan_path": str(f2_path), "plan": f2_doc},
            ],
        }
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")
        prof_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "name": "多层住宅",
            "plan_file": str(f1_path),
            "plan_sha256": hashlib.sha256(f1_path.read_bytes()).hexdigest(),
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")

        def emit_qty_and_xlsx(src_path, json_out, xlsx_out):
            doc = json.loads(src_path.read_text(encoding="utf-8"))
            res = pq.compute(doc)
            quote = pq.price(res, prices)
            json_out.write_text(json.dumps({
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(src_path.resolve()), "planSha256": hashlib.sha256(src_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
                "quote": quote,
            }, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(xlsx_out, src_path, res, quote)
            return res, quote

        q1_json, q1_xlsx = rep_dir / "quantity.json", rep_dir / "quote.xlsx"
        q2_json, q2_xlsx = rep_dir / "quantity_f2.json", rep_dir / "quote_f2.xlsx"
        qb_json, qb_xlsx = rep_dir / "quantity_building.json", rep_dir / "quote_building.xlsx"
        emit_qty_and_xlsx(f1_path, q1_json, q1_xlsx)
        emit_qty_and_xlsx(f2_path, q2_json, q2_xlsx)
        _res_b, quote_b = emit_qty_and_xlsx(b_path, qb_json, qb_xlsx)

        # 校验整楼 xlsx 隐藏表记录 perFloorHeights 与 floorCount
        b_meta = ps._quote_version(qb_xlsx)
        check("整楼报价单 _version 写入逐层层高与楼层数",
              (b_meta.get("floorCount"), ps._per_floor_heights_match(b_meta.get("perFloorHeights"), {"1": 3000, "2": 3300})),
              (2, True))

        deck_path = rep_dir / "deck.json"
        html_path = rep_dir / "report.html"
        deck_path.write_text(json.dumps({
            "title": "多层住宅方案汇报",
            "project_profile": str(prof_path),
            "plan_json": str(f1_path),
            "building_json": str(b_path),
            "quantity_json": str(qb_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        html_text = html_path.read_text(encoding="utf-8")
        check("离线网页汇报展示 plan_quantity 整楼面积与分楼层明细",
              ("24.0 ㎡" in html_text, "首层" in html_text, "二层" in html_text, "3300 mm" in html_text),
              (True, True, True, True))

        # 1. 整楼 + 一层 + 二层工程量与报价共存时，阶段检查与交付中心全部通过
        status = ps.inspect(rep_dir, f1_path, prof_path, skip={3, 5, 6}, with_quote=True)
        delivery_ok = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("多层项目整楼与分楼层工程量/报价共存通过阶段检查与交付中心",
              (status["nextStage"], delivery_ok["ready"], delivery_ok["mismatched"], delivery_ok["stale"]),
              (None, True, [], []))

        # 2. 仅修改二层层高 3300→3600：重算前阻断二层与整楼，重算二层+整楼+汇报后全部通过（不误判需绑定一层哈希）
        old_qb_xlsx = root / "old_quote_building.xlsx"
        shutil.copy2(qb_xlsx, old_qb_xlsx)
        applied = project_change.apply_change(root, prof_path, {"storey_height_mm": 3600, "level": 2}, version_id="v-r23")
        delivery_before = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        before_stale = {item["path"] for item in delivery_before["stale"]}
        check("改二层后重算前阻断二层与整楼成果，一层成果不误报过期",
              (applied["ok"], delivery_before["ready"],
               ".design-agent/report/quantity.json" not in before_stale,
               ".design-agent/report/quantity_f2.json" in before_stale,
               ".design-agent/report/quantity_building.json" in before_stale),
              (True, False, True, True, True))

        # 重算二层与整楼工程量/报价 + 重建网页汇报
        time.sleep(0.02)
        emit_qty_and_xlsx(f2_path, q2_json, q2_xlsx)
        emit_qty_and_xlsx(b_path, qb_json, qb_xlsx)
        deck_path.write_text(json.dumps({
            "title": "多层住宅方案汇报（二层 3600）",
            "project_profile": str(prof_path),
            "plan_json": str(f1_path),
            "building_json": str(b_path),
            "quantity_json": str(qb_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        delivery_after = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("重算二层与整楼工程量/报价并重建汇报后交付通过",
              (delivery_after["ready"], delivery_after["mismatched"], delivery_after["stale"]),
              (True, [], []))

        # 3. 用旧版整楼报价单替换当前文件：必须被错配检查拦截
        shutil.copy2(old_qb_xlsx, qb_xlsx)
        delivery_tampered = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("旧版整楼报价单替换当前文件时仍被交付中心拦截",
              (delivery_tampered["ready"], any("quote_building.xlsx" in item["path"] for item in delivery_tampered["mismatched"])),
              (False, True))

        # 4. 混入无关外部平面的工程量 JSON：必须被错配检查拦截
        emit_qty_and_xlsx(b_path, qb_json, qb_xlsx)
        foreign_plan = root / "other.plan.json"
        foreign_doc = make_floor(1, 2900)
        foreign_plan.write_text(json.dumps(foreign_doc, ensure_ascii=False), encoding="utf-8")
        foreign_qty = rep_dir / "quantity_foreign.json"
        emit_qty_and_xlsx(foreign_plan, foreign_qty, root / "unused.xlsx")
        delivery_foreign = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("混入无关外部平面工程量时仍被拦截",
              (delivery_foreign["ready"], any("quantity_foreign.json" in item["path"] for item in delivery_foreign["mismatched"])),
              (False, True))
        foreign_qty.unlink()

        # 5. 直接以 building.json 作为 --plan 入口验收与交付（档案绑定 building.json）
        prof_b_path = rep_dir / "project.json"
        prof_b_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "name": "多层住宅",
            "plan_file": str(b_path),
            "plan_sha256": hashlib.sha256(b_path.read_bytes()).hexdigest(),
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        status_b = ps.inspect(rep_dir, b_path, prof_b_path, skip={3, 5, 6}, with_quote=True)
        delivery_b = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=b_path, profile=prof_b_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("直接传入 building.json 作为 --plan 入口时阶段检查与交付中心通过",
              (status_b["nextStage"], delivery_b["ready"], delivery_b["mismatched"], delivery_b["stale"]),
              (None, True, [], []))

        # 6. 二层层高未确认（pending）时，即使一层已确认，整楼与二层工程量/报价也不得按正式版放行
        f2_pending = json.loads(f2_path.read_text(encoding="utf-8"))
        f2_pending["storey"]["height_source"] = "default"
        f2_pending["storey"]["height_status"] = "pending"
        f2_path.write_text(json.dumps(f2_pending, ensure_ascii=False), encoding="utf-8")
        b_pending = json.loads(b_path.read_text(encoding="utf-8"))
        b_pending["floors"][1]["plan"] = f2_pending
        b_path.write_text(json.dumps(b_pending, ensure_ascii=False), encoding="utf-8")
        prof_path.write_text(json.dumps({
            "schema": "design-agent/project@1",
            "name": "多层住宅",
            "plan_file": str(f1_path),
            "plan_sha256": hashlib.sha256(f1_path.read_bytes()).hexdigest(),
            "storey_height_mm": 3000,
            "storey_height_source": "user",
            "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        emit_qty_and_xlsx(f2_path, q2_json, q2_xlsx)
        emit_qty_and_xlsx(b_path, qb_json, qb_xlsx)
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        delivery_pending = project_delivery.build_delivery(
            root, report_dir=rep_dir, plan=f1_path, profile=prof_path, skip=[3, 5, 6], with_quote=True, dry_run=True
        )
        check("任一楼层层高未确认时整楼与该层成果被交付中心拦截",
              (delivery_pending["ready"],
               any("quantity_building.json" in item["path"] for item in delivery_pending["mismatched"]),
               any("quote_building.xlsx" in item["path"] for item in delivery_pending["mismatched"])),
              (False, True, True))


def test_round24_delivery_quote_pairing_building_validity_and_clash_sync():
    section("第二十四轮：整楼报价防顶替、双入口整楼有效性统一、精修同步告警与碰撞删除口径统一")
    import hashlib
    import json
    import shutil
    import struct
    import time
    import build_web_report
    import clash_check
    import clash_export_glb
    import pipeline_status as ps
    import plan_calibrate
    import project_delivery

    def make_floor(level, height, width=4000, depth=3000, status="confirmed"):
        return {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "level": level,
            "storey": {
                "level": level,
                "height": height,
                "height_source": "user" if status == "confirmed" else "default",
                "height_status": status,
            },
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [width, 0], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W2", "start": [width, 0], "end": [width, depth], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W3", "start": [width, depth], "end": [0, depth], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W4", "start": [0, depth], "end": [0, 0], "thickness": 200, "height": height, "height_source": "storey"},
            ],
            "openings": [],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[0, 0], [width, 0], [width, depth], [0, depth]], "area_m2": round(width * depth / 1e6, 2), "confidence": "high"}],
        }

    prices = {
        "currency": "CNY",
        "items": [{"code": "W1", "name": "墙面乳胶漆", "basis": "wall_area_dry", "price": 100, "waste": 0.0}],
        "fees": [],
    }

    def emit_q(src_path, json_out, xlsx_out):
        doc = json.loads(src_path.read_text(encoding="utf-8"))
        res = pq.compute(doc)
        quote = pq.price(res, prices)
        if json_out is not None:
            json_out.write_text(json.dumps({
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(src_path.resolve()), "planSha256": hashlib.sha256(src_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
                "quote": quote,
            }, ensure_ascii=False), encoding="utf-8")
        if xlsx_out is not None:
            pq.write_xlsx(xlsx_out, src_path, res, quote)
        return res, quote

    def setup_project(root, b_doc=None, f1_doc=None, f2_doc=None):
        plans_dir = root / ".design-agent" / "plans"
        rep_dir = root / ".design-agent" / "report"
        plans_dir.mkdir(parents=True, exist_ok=True)
        rep_dir.mkdir(parents=True, exist_ok=True)
        f1 = f1_doc if f1_doc is not None else make_floor(1, 3000)
        f2 = f2_doc if f2_doc is not None else make_floor(2, 3300)
        f1_path = plans_dir / "floor1.plan.json"
        f2_path = plans_dir / "floor2.plan.json"
        b_path = plans_dir / "demo.building.json"
        f1_path.write_text(json.dumps(f1, ensure_ascii=False), encoding="utf-8")
        f2_path.write_text(json.dumps(f2, ensure_ascii=False), encoding="utf-8")
        if b_doc is None:
            b_doc = {
                "schema": "design-agent/building@1",
                "units": "mm",
                "floors": [
                    {"level": 1, "name": "首层", "elevation": 0, "height": 3000, "plan_path": str(f1_path.resolve()), "plan": f1},
                    {"level": 2, "name": "二层", "elevation": 3000, "height": 3300, "plan_path": str(f2_path.resolve()), "plan": f2},
                ],
            }
        b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")
        prof_f1 = rep_dir / "project.json"
        prof_b = rep_dir / "project_building.json"
        prof_f1.write_text(json.dumps({
            "schema": "design-agent/project@1", "name": "两层住宅",
            "plan_file": str(f1_path), "plan_sha256": hashlib.sha256(f1_path.read_bytes()).hexdigest(),
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")
        prof_b.write_text(json.dumps({
            "schema": "design-agent/project@1", "name": "两层住宅",
            "plan_file": str(b_path), "plan_sha256": hashlib.sha256(b_path.read_bytes()).hexdigest(),
            "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
        }, ensure_ascii=False), encoding="utf-8")
        return plans_dir, rep_dir, f1_path, f2_path, b_path, prof_f1, prof_b

    # 1. P1：整楼报价不能被一层报价顶替（仅一层 Excel / 改名顶替 -> 拦截；同名冲突但正确整楼表存在 -> 选入整楼表）
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _, rep_dir, f1_path, _f2_path, b_path, prof_f1, prof_b = setup_project(root)
        qb_json = rep_dir / "quantity_building.json"
        q1_xlsx = rep_dir / "quote.xlsx"
        emit_q(b_path, qb_json, None)
        emit_q(f1_path, None, q1_xlsx)
        deck_path = rep_dir / "deck.json"
        html_path = rep_dir / "report.html"
        deck_path.write_text(json.dumps({
            "title": "两层住宅汇报", "project_profile": str(prof_f1),
            "plan_json": str(f1_path), "building_json": str(b_path), "quantity_json": str(qb_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        d_only_f1_from_f1 = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)
        deck_path.write_text(json.dumps({
            "title": "两层住宅汇报", "project_profile": str(prof_b),
            "plan_json": str(b_path), "building_json": str(b_path), "quantity_json": str(qb_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        d_only_f1_from_b = project_delivery.build_delivery(root, report_dir=rep_dir, plan=b_path, profile=prof_b, skip=[3, 5, 6], with_quote=True, dry_run=True)
        check("仅保留一层 quote.xlsx 时，整楼汇报从单层与整楼双入口均被拦截",
              (d_only_f1_from_f1["ready"], d_only_f1_from_b["ready"]),
              (False, False))

        # 把一层工作簿改名为 quote_building.xlsx：双入口同样必须拦截
        fake_qb_xlsx = rep_dir / "quote_building.xlsx"
        shutil.move(str(q1_xlsx), str(fake_qb_xlsx))
        d_renamed_b = project_delivery.build_delivery(root, report_dir=rep_dir, plan=b_path, profile=prof_b, skip=[3, 5, 6], with_quote=True, dry_run=True)
        deck_path.write_text(json.dumps({
            "title": "两层住宅汇报", "project_profile": str(prof_f1),
            "plan_json": str(f1_path), "building_json": str(b_path), "quantity_json": str(qb_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        d_renamed_f1 = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)
        check("一层工作簿改名为 quote_building.xlsx 时双入口均拦截",
              (d_renamed_f1["ready"], d_renamed_b["ready"]),
              (False, False))

        # 整楼 JSON 命名为 quantity.json、一层表为 quote.xlsx、正确整楼表 quote_building.xlsx 同在目录 -> 通过且归档含整楼表
        qb_json.unlink()
        fake_qb_xlsx.unlink()
        q_main_json = rep_dir / "quantity.json"
        emit_q(b_path, q_main_json, rep_dir / "quote_building.xlsx")
        emit_q(f1_path, rep_dir / "quantity_f1.json", rep_dir / "quote.xlsx")
        deck_path.write_text(json.dumps({
            "title": "两层住宅汇报", "project_profile": str(prof_f1),
            "plan_json": str(f1_path), "building_json": str(b_path), "quantity_json": str(q_main_json),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        d_coexist = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)
        archived_sources = [Path(item["source"]).name for item in d_coexist["files"]]
        check("整楼 JSON 名为 quantity.json 且正确整楼表在目录中时通过并纳入 quote_building.xlsx",
              (d_coexist["ready"], "quote_building.xlsx" in archived_sources),
              (True, True))

    # 2. P1：整楼有效性双入口统一（空二层 / 外层与内嵌层高冲突 / 盘上二层平面改层高、改轮廓、变 pending）
    def check_invalid_building_both_entries(label, mutate_fn):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _, rep_dir, f1_path, f2_path, b_path, prof_f1, prof_b = setup_project(root)
            qb_json = rep_dir / "quantity_building.json"
            qb_xlsx = rep_dir / "quote_building.xlsx"
            mutate_fn(f1_path, f2_path, b_path)
            # 刷新档案哈希以排除过期干扰，专注验证有效性
            prof_b.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "两层住宅",
                "plan_file": str(b_path), "plan_sha256": hashlib.sha256(b_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            emit_q(b_path, qb_json, qb_xlsx)
            deck_path = rep_dir / "deck.json"
            html_path = rep_dir / "report.html"
            deck_path.write_text(json.dumps({
                "title": "两层住宅汇报", "project_profile": str(prof_f1),
                "plan_json": str(f1_path), "building_json": str(b_path), "quantity_json": str(qb_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck_path, out_override=str(html_path))
            res_f1 = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)
            deck_path.write_text(json.dumps({
                "title": "两层住宅汇报", "project_profile": str(prof_b),
                "plan_json": str(b_path), "building_json": str(b_path), "quantity_json": str(qb_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck_path, out_override=str(html_path))
            res_b = project_delivery.build_delivery(root, report_dir=rep_dir, plan=b_path, profile=prof_b, skip=[3, 5, 6], with_quote=True, dry_run=True)
            check(label, (res_f1["ready"], res_b["ready"]), (False, False))

    def _empty_f2(_f1, _f2, b_path):
        b = json.loads(b_path.read_text(encoding="utf-8"))
        b["floors"][1].pop("plan_path", None)
        b["floors"][1]["plan"]["rooms"] = []
        b["floors"][1]["plan"]["walls"] = []
        b_path.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    def _outer_embed_conflict(_f1, _f2, b_path):
        b = json.loads(b_path.read_text(encoding="utf-8"))
        b["floors"][1]["height"] = 3800
        b_path.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    def _disk_height_drift(_f1, f2_path, _b):
        f2 = json.loads(f2_path.read_text(encoding="utf-8"))
        f2["storey"]["height"] = 3600
        for w in f2["walls"]:
            w["height"] = 3600
        f2_path.write_text(json.dumps(f2, ensure_ascii=False), encoding="utf-8")

    def _disk_geom_drift(_f1, f2_path, _b):
        f2 = make_floor(2, 3300, width=5000, depth=3000)
        f2_path.write_text(json.dumps(f2, ensure_ascii=False), encoding="utf-8")

    def _disk_pending_drift(_f1, f2_path, _b):
        f2 = make_floor(2, 3300, status="pending")
        f2_path.write_text(json.dumps(f2, ensure_ascii=False), encoding="utf-8")

    check_invalid_building_both_entries("二层为空且无外部引用时双入口均拦截", _empty_f2)
    check_invalid_building_both_entries("二层外层 height=3800 与内嵌 3300 冲突时双入口均拦截", _outer_embed_conflict)
    check_invalid_building_both_entries("二层盘上 plan_path 层高改为 3600 与整楼内嵌不同步时双入口均拦截", _disk_height_drift)
    check_invalid_building_both_entries("二层盘上 plan_path 轮廓改动与整楼内嵌不同步时双入口均拦截", _disk_geom_drift)
    check_invalid_building_both_entries("二层盘上 plan_path 状态变为 pending 与整楼内嵌不同步时双入口均拦截", _disk_pending_drift)

    # 独立一层交付不受目录中损坏的整楼文件影响
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _, rep_dir, f1_path, _f2_path, b_path, prof_f1, _prof_b = setup_project(root)
        _empty_f2(f1_path, _f2_path, b_path)
        emit_q(f1_path, rep_dir / "quantity.json", rep_dir / "quote.xlsx")
        deck_path = rep_dir / "deck.json"
        html_path = rep_dir / "report.html"
        deck_path.write_text(json.dumps({
            "title": "首层独立汇报", "project_profile": str(prof_f1),
            "plan_json": str(f1_path), "quantity_json": str(rep_dir / "quantity.json"),
        }, ensure_ascii=False), encoding="utf-8")
        time.sleep(0.02)
        build_web_report.build_html(deck_path, out_override=str(html_path))
        d_f1_solo = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)
        check("独立一层交付不受无关损坏整楼文件影响",
              (d_f1_solo["ready"], d_f1_solo["mismatched"]),
              (True, []))

    # 3. P2：plan_calibrate sync_floor_into_building 前置冲突校验与未匹配明确原因
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _, _, _f1_path, f2_path, b_path, _, _ = setup_project(root)
        conflict_raised = False
        try:
            plan_calibrate.sync_floor_into_building(b_path, f2_path, level=3, check_only=True)
        except ValueError:
            conflict_raised = True
        extra_path = root / "floor9.plan.json"
        extra_path.write_text(json.dumps(make_floor(9, 3400), ensure_ascii=False), encoding="utf-8")
        unmatched = plan_calibrate.sync_floor_into_building(b_path, extra_path, level=9)
        check("sync-floor 前置校验拦截路径与楼层冲突，未匹配时返回明确原因",
              (conflict_raised, unmatched["synced"], bool(unmatched.get("reason"))),
              (True, False, True))

    # 4. P2：deleted_components / deletions 与原构件同在数组时，碰撞检查与 GLB 导出一致剔除
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        base_model = {
            "schema": "design-agent/clash-model@1",
            "components": [
                {"id": "B1", "kind": "beam", "level": "1F", "box": {"min_x": 0, "min_y": 0, "min_z": 2500, "max_x": 4000, "max_y": 300, "max_z": 3000}},
                {"id": "D1", "kind": "duct", "level": "1F", "box": {"min_x": 1500, "min_y": -500, "min_z": 2600, "max_x": 2000, "max_y": 800, "max_z": 2900}},
            ],
        }
        prev_rep = clash_check.check_model(base_model)
        for field_name, payload in (("deleted_components", ["D1"]), ("deletions", [{"component_id": "D1"}])):
            del_model = {**base_model, field_name: payload}
            cur_rep = clash_check.recheck(clash_check.check_model(del_model), prev_rep)
            glb_path = root / f"{field_name}.glb"
            clash_export_glb.export_clash_model_to_glb(del_model, report=cur_rep, out_path=glb_path)
            raw = glb_path.read_bytes()
            clen, _ = struct.unpack_from("<II", raw, 12)
            glb_json = json.loads(raw[20 : 20 + clen].decode("utf-8"))
            obj_ids = {o.get("component_id") or o.get("id") for o in ((glb_json.get("extras") or {}).get("designAgent") or {}).get("objects") or []}
            check(f"{field_name} 与原构件同在数组时碰撞检查与 GLB 均剔除 D1 并关闭旧碰撞",
                  (cur_rep["ok"], len(cur_rep["issues"]), len(cur_rep["diff"]["resolved"]), "D1" not in obj_ids, "B1" in obj_ids),
                  (True, 0, 1, True, True))


def test_round25_opening_sync_missing_contour_height_conflict_and_excluded_floor():
    section("第二十五轮：门窗同步校验、缺失房间轮廓拦截、层高冲突预算不误判、外部损坏文件与排除楼层统一")
    import hashlib
    import json
    import time
    import build_web_report
    import plan_budget
    import project_delivery

    def make_floor(level, height, openings=None, polygon=None):
        poly = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]] if polygon is None else polygon
        return {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "level": level,
            "storey": {"level": level, "height": height, "height_source": "user", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": height, "height_source": "storey"},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": height, "height_source": "storey"},
            ],
            "openings": list(openings or []),
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": poly, "area_m2": 12.0, "confidence": "high"}],
        }

    prices = {
        "currency": "CNY",
        "items": [{"code": "W1", "name": "墙面乳胶漆", "basis": "wall_area_dry", "price": 100, "waste": 0.0}],
        "fees": [],
    }

    def run_case(mutate_fn, emit_f2=True):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            f1 = make_floor(1, 3000)
            f2 = make_floor(2, 3300)
            f1_path = plans_dir / "floor1.plan.json"
            f2_path = plans_dir / "floor2.plan.json"
            b_path = plans_dir / "demo.building.json"
            f1_path.write_text(json.dumps(f1, ensure_ascii=False), encoding="utf-8")
            f2_path.write_text(json.dumps(f2, ensure_ascii=False), encoding="utf-8")
            b_doc = {
                "schema": "design-agent/building@1",
                "units": "mm",
                "floors": [
                    {"level": 1, "name": "首层", "elevation": 0, "height": 3000, "plan_path": str(f1_path.resolve()), "plan": f1},
                    {"level": 2, "name": "二层", "elevation": 3000, "height": 3300, "plan_path": str(f2_path.resolve()), "plan": f2},
                ],
            }
            b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")
            mutate_fn(f1_path, f2_path, b_path)

            prof_f1 = rep_dir / "project.json"
            prof_b = rep_dir / "project_building.json"
            prof_f1.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "两层住宅",
                "plan_file": str(f1_path), "plan_sha256": hashlib.sha256(f1_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            prof_b.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "两层住宅",
                "plan_file": str(b_path), "plan_sha256": hashlib.sha256(b_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")

            def emit(src_path, j_out, x_out):
                doc = json.loads(src_path.read_text(encoding="utf-8"))
                res = pq.compute(doc)
                qt = pq.price(res, prices)
                j_out.write_text(json.dumps({
                    "schema": "design-agent/quantity@1",
                    "source": {"plan": str(src_path.resolve()), "planSha256": hashlib.sha256(src_path.read_bytes()).hexdigest()},
                    "parameters": res["parameters"], "quantities": res, "quote": qt,
                }, ensure_ascii=False), encoding="utf-8")
                pq.write_xlsx(x_out, src_path, res, qt)
                return res, qt

            emit(f1_path, rep_dir / "quantity_f1.json", rep_dir / "quote.xlsx")
            if emit_f2:
                emit(f2_path, rep_dir / "quantity_f2.json", rep_dir / "quote_f2.xlsx")
            b_res, b_qt = emit(b_path, rep_dir / "quantity_building.json", rep_dir / "quote_building.xlsx")
            bud = plan_budget.check_budget(json.loads(b_path.read_text(encoding="utf-8")), prices=prices, budget=9000)

            deck = rep_dir / "deck.json"
            html = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "两层住宅", "project_profile": str(prof_f1),
                "plan_json": str(f1_path), "building_json": str(b_path), "quantity_json": str(rep_dir / "quantity_building.json"),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            d_f1 = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)

            deck.write_text(json.dumps({
                "title": "两层住宅", "project_profile": str(prof_b),
                "plan_json": str(b_path), "building_json": str(b_path), "quantity_json": str(rep_dir / "quantity_building.json"),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            d_b = project_delivery.build_delivery(root, report_dir=rep_dir, plan=b_path, profile=prof_b, skip=[3, 5, 6], with_quote=True, dry_run=True)
            return d_f1["ready"], d_b["ready"], b_qt["total"], bud

    # 1. P1：仅在二层盘上文件加门/加窗未同步到 building.json -> 双入口拦截；同步后 -> 通过且金额准确
    door_op = {"id": "D1", "type": "door", "style": "swing", "wall": "W1", "offset": 1000, "width": 1000, "height": 2100, "sill": 0}
    win_op = {"id": "C1", "type": "window", "wall": "W1", "offset": 1000, "width": 1000, "height": 1300, "sill": 900}

    def _add_door_disk(_f1, f2p, _bp):
        d = json.loads(f2p.read_text(encoding="utf-8"))
        d["openings"].append(door_op)
        f2p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")

    def _add_door_sync(_f1, f2p, bp):
        _add_door_disk(_f1, f2p, bp)
        b = json.loads(bp.read_text(encoding="utf-8"))
        b["floors"][1]["plan"]["openings"].append(door_op)
        bp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    def _add_win_disk(_f1, f2p, _bp):
        d = json.loads(f2p.read_text(encoding="utf-8"))
        d["openings"].append(win_op)
        f2p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")

    def _add_win_sync(_f1, f2p, bp):
        _add_win_disk(_f1, f2p, bp)
        b = json.loads(bp.read_text(encoding="utf-8"))
        b["floors"][1]["plan"]["openings"].append(win_op)
        bp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    r_dd = run_case(_add_door_disk)
    r_ds = run_case(_add_door_sync)
    r_wd = run_case(_add_win_disk)
    r_ws = run_case(_add_win_sync)
    check("二层盘上新增门未同步到整楼时双入口拦截，同步后通过且整楼 8610 元",
          (r_dd[0], r_dd[1], r_ds[0], r_ds[1], r_ds[2]),
          (False, False, True, True, 8610.0))
    check("二层盘上新增窗未同步到整楼时双入口拦截，同步后通过且整楼 8690 元",
          (r_wd[0], r_wd[1], r_ws[0], r_ws[1], r_ws[2]),
          (False, False, True, True, 8690.0))

    # 2. P1：二层房间 polygon 清空但保留 area_m2=12 -> 预算 incomplete 且双入口拦截归档
    def _no_contour(_f1, f2p, bp):
        f2 = make_floor(2, 3300, polygon=[])
        f2p.write_text(json.dumps(f2, ensure_ascii=False), encoding="utf-8")
        b = json.loads(bp.read_text(encoding="utf-8"))
        b["floors"][1]["plan"] = f2
        bp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    r_nc = run_case(_no_contour)
    check("二层房间缺有效轮廓仅留 area_m2 时预算判 incomplete 且双入口拦截",
          (r_nc[0], r_nc[1], r_nc[3]["status"], r_nc[3]["satisfied"]),
          (False, False, "incomplete", False))

    # 3. P1：二层外层 height=3800 与内嵌 3300 冲突 -> 预算保留试算值 8820 但判 incomplete 且列出两处高度
    def _height_conflict(_f1, _f2p, bp):
        b = json.loads(bp.read_text(encoding="utf-8"))
        b["floors"][1]["height"] = 3800
        bp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    r_hc = run_case(_height_conflict)
    check("层高冲突时预算保留试算值 8820 且判 incomplete 并列出 3800/3300 两处高度",
          (r_hc[0], r_hc[1], r_hc[3]["status"], r_hc[3]["satisfied"], r_hc[3]["total"],
           "3800" in r_hc[3]["message"] and "3300" in r_hc[3]["message"]),
          (False, False, "incomplete", False, 8820.0, True))

    # 4. P2：显式绑定的外部 plan_path 不存在 / JSON 截断 / 零字节 / 空对象 -> 双入口拦截；显式移除引用 -> 通过
    r_miss = run_case(lambda _f1, f2p, _bp: f2p.unlink(), emit_f2=False)
    r_bad = run_case(lambda _f1, f2p, _bp: f2p.write_text("{broken", encoding="utf-8"), emit_f2=False)
    r_zero = run_case(lambda _f1, f2p, _bp: f2p.write_bytes(b""), emit_f2=False)
    r_empty = run_case(lambda _f1, f2p, _bp: f2p.write_text("{}", encoding="utf-8"), emit_f2=False)

    def _detach(_f1, _f2p, bp):
        b = json.loads(bp.read_text(encoding="utf-8"))
        b["floors"][1].pop("plan_path", None)
        bp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    r_det = run_case(_detach, emit_f2=False)
    check("显式外部 plan_path 缺失/截断/零字节/空对象均拦截，移除引用后自包含整楼通过",
          (r_miss[0], r_miss[1], r_bad[0], r_bad[1], r_zero[0], r_zero[1], r_empty[0], r_empty[1], r_det[0], r_det[1]),
          (False, False, False, False, False, False, False, False, True, True))

    # 5. P2：二层标记 excluded=true -> 工程量、预算与双入口交付口径完全统一（仅计首层 4200 元并通过）
    def _exclude_f2(_f1, _f2p, bp):
        b = json.loads(bp.read_text(encoding="utf-8"))
        b["floors"][1]["excluded"] = True
        bp.write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")

    r_exc = run_case(_exclude_f2, emit_f2=False)
    check("二层 excluded=true 时工程量、预算与双入口交付口径统一（仅计首层 4200 元并通过）",
          (r_exc[0], r_exc[1], r_exc[2], r_exc[3]["satisfied"]),
          (True, True, 4200.0, True))


def test_round26_single_floor_contour_pricing_and_column_sync():
    section("第二十六轮：独立单层缺轮廓计价/交付拦截与柱子扣量同步校验")
    import copy
    import hashlib
    import json
    import time
    import build_web_report
    import plan_budget
    import project_delivery

    wall_prices = {
        "currency": "CNY",
        "items": [{"code": "W1", "name": "墙面乳胶漆", "basis": "wall_area_dry", "price": 100, "waste": 0.0}],
        "fees": [],
    }
    door_only_prices = {
        "currency": "CNY",
        "items": [{"code": "D1", "name": "平开门", "basis": "door_swing_count", "price": 1200, "waste": 0.0}],
        "fees": [],
    }

    def run_single(rooms, prices_cfg, openings=None, forge_complete=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = {
                "schema": "design-agent/plan@1",
                "units": "mm",
                "level": 1,
                "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
                "walls": [
                    {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                ],
                "openings": list(openings or []),
                "columns": [],
                "rooms": rooms,
            }
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "单层住宅",
                "plan_file": str(p_path), "plan_sha256": hashlib.sha256(p_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices_cfg)
            bud = plan_budget.check_budget(plan, prices=prices_cfg, budget=10000)
            qt_out = copy.deepcopy(qt)
            if forge_complete:
                qt_out["complete"] = True
                qt_out["totalLabel"] = "合计"
                qt_out["missing"] = []
            q_json = rep_dir / "quantity.json"
            q_xlsx = rep_dir / "quote.xlsx"
            q_json.write_text(json.dumps({
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": hashlib.sha256(p_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"], "quantities": res, "quote": qt_out,
            }, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(q_xlsx, p_path, res, qt_out)
            deck = rep_dir / "deck.json"
            html = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "单层住宅", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=True, dry_run=True)
            return qt["complete"], bud["status"], deliv["ready"], qt["total"]

    ok_room = {"id": "R1", "name": "卧室", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}
    empty_poly = {"id": "R1", "name": "卧室", "polygon": [], "area_m2": 12.0, "confidence": "high"}
    no_poly = {"id": "R1", "name": "卧室", "area_m2": 12.0, "confidence": "high"}
    collinear_poly = {"id": "R1", "name": "卧室", "polygon": [[0, 0], [2000, 0], [4000, 0]], "area_m2": 12.0, "confidence": "high"}
    void_room = {"id": "R2", "name": "挑空区", "type": "void", "polygon": [], "area_m2": 0.0}
    partial_missing = {"id": "R2", "name": "书房", "polygon": [], "area_m2": 8.0, "confidence": "high"}

    check("独立单层正常卧室报价完整且交付通过（4200 元）",
          run_single([ok_room], wall_prices),
          (True, "satisfied", True, 4200.0))
    check("独立单层空 polygon 报价不完整且交付拦截",
          run_single([empty_poly], wall_prices)[:3],
          (False, "incomplete", False))
    check("独立单层删 polygon 字段报价不完整且交付拦截",
          run_single([no_poly], wall_prices)[:3],
          (False, "incomplete", False))
    check("独立单层正常卧室+缺轮廓书房报价不完整且交付拦截",
          run_single([ok_room, partial_missing], wall_prices)[:3],
          (False, "incomplete", False))
    check("独立单层三点共线退化轮廓报价不完整且交付拦截",
          run_single([collinear_poly], wall_prices)[:3],
          (False, "incomplete", False))
    check("独立单层正常卧室+挑空区 void 报价完整且交付通过（4200 元）",
          run_single([ok_room, void_room], wall_prices),
          (True, "satisfied", True, 4200.0))
    check("独立单层缺轮廓房间但仅按门数计价（不依赖轮廓）时报价完整且交付通过",
          run_single([empty_poly], door_only_prices, openings=[
              {"id": "D1", "type": "door", "style": "swing", "wall": "W1", "offset": 1000, "width": 900, "height": 2100, "sill": 0}
          ]),
          (True, "satisfied", True, 1200.0))
    check("旧/伪造 JSON 强行写 complete=True 时按当前盘上平面复核仍拦截",
          run_single([empty_poly], wall_prices, forge_complete=True)[2],
          False)

    # 2. P1：二层柱子及 column_cuts/exposed_mm 变更未同步 -> 双入口拦截；同步与纯平移 -> 双入口通过
    def make_col_floor(level, height, with_col=False, shift=(0.0, 0.0)):
        dx, dy = shift
        walls = [
            {"id": "W1", "start": [0 + dx, 0 + dy], "end": [4000 + dx, 0 + dy], "thickness": 200, "height": height, "height_source": "storey"},
            {"id": "W2", "start": [4000 + dx, 0 + dy], "end": [4000 + dx, 3000 + dy], "thickness": 200, "height": height, "height_source": "storey"},
            {"id": "W3", "start": [4000 + dx, 3000 + dy], "end": [0 + dx, 3000 + dy], "thickness": 200, "height": height, "height_source": "storey"},
            {"id": "W4", "start": [0 + dx, 3000 + dy], "end": [0 + dx, 0 + dy], "thickness": 200, "height": height, "height_source": "storey"},
        ]
        room = {
            "id": "R1", "name": "办公室",
            "polygon": [[0 + dx, 0 + dy], [4000 + dx, 0 + dy], [4000 + dx, 3000 + dy], [0 + dx, 3000 + dy]],
            "area_m2": 12.0, "confidence": "high",
        }
        cols = []
        if with_col:
            cols.append({"id": "K1", "center": [250 + dx, 250 + dy], "width": 500, "depth": 500, "height": height, "height_source": "storey"})
            room["column_cuts"] = [{"polygon": [[0 + dx, 0 + dy], [500 + dx, 0 + dy], [500 + dx, 500 + dy], [0 + dx, 500 + dy]], "exposed_mm": 1000.0}]
            room["area_m2"] = 11.75
            walls[0]["column_spans"] = [[0.0, 500.0]]
        return {
            "schema": "design-agent/plan@1", "units": "mm", "level": level,
            "storey": {"level": level, "height": height, "height_source": "user", "height_status": "confirmed"},
            "walls": walls, "openings": [], "columns": cols, "rooms": [room],
        }

    def run_col_case(disk_with_col, embed_with_col, embed_shift=(0.0, 0.0)):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            f1 = make_col_floor(1, 3000, with_col=False)
            f2_disk = make_col_floor(2, 3300, with_col=disk_with_col)
            f2_embed = make_col_floor(2, 3300, with_col=embed_with_col, shift=embed_shift)
            f1_path = plans_dir / "floor1.plan.json"
            f2_path = plans_dir / "floor2.plan.json"
            b_path = plans_dir / "demo.building.json"
            f1_path.write_text(json.dumps(f1, ensure_ascii=False), encoding="utf-8")
            f2_path.write_text(json.dumps(f2_disk, ensure_ascii=False), encoding="utf-8")
            b_doc = {
                "schema": "design-agent/building@1", "units": "mm",
                "floors": [
                    {"level": 1, "name": "首层", "elevation": 0, "height": 3000, "plan_path": str(f1_path.resolve()), "plan": f1},
                    {"level": 2, "name": "二层", "elevation": 3000, "height": 3300, "plan_path": str(f2_path.resolve()), "plan": f2_embed},
                ],
            }
            b_path.write_text(json.dumps(b_doc, ensure_ascii=False), encoding="utf-8")
            prof_f1 = rep_dir / "project.json"
            prof_b = rep_dir / "project_building.json"
            prof_f1.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "柱子测试",
                "plan_file": str(f1_path), "plan_sha256": hashlib.sha256(f1_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            prof_b.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "柱子测试",
                "plan_file": str(b_path), "plan_sha256": hashlib.sha256(b_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")

            def emit(src_path, j_out, x_out):
                doc = json.loads(src_path.read_text(encoding="utf-8"))
                r = pq.compute(doc)
                q = pq.price(r, wall_prices)
                j_out.write_text(json.dumps({
                    "schema": "design-agent/quantity@1",
                    "source": {"plan": str(src_path.resolve()), "planSha256": hashlib.sha256(src_path.read_bytes()).hexdigest()},
                    "parameters": r["parameters"], "quantities": r, "quote": q,
                }, ensure_ascii=False), encoding="utf-8")
                pq.write_xlsx(x_out, src_path, r, q)

            emit(f1_path, rep_dir / "quantity_f1.json", rep_dir / "quote.xlsx")
            emit(f2_path, rep_dir / "quantity_f2.json", rep_dir / "quote_f2.xlsx")
            emit(b_path, rep_dir / "quantity_building.json", rep_dir / "quote_building.xlsx")
            deck = rep_dir / "deck.json"
            html = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "柱子测试", "project_profile": str(prof_f1),
                "plan_json": str(f1_path), "building_json": str(b_path), "quantity_json": str(rep_dir / "quantity_building.json"),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            d_f1 = project_delivery.build_delivery(root, report_dir=rep_dir, plan=f1_path, profile=prof_f1, skip=[3, 5, 6], with_quote=True, dry_run=True)
            deck.write_text(json.dumps({
                "title": "柱子测试", "project_profile": str(prof_b),
                "plan_json": str(b_path), "building_json": str(b_path), "quantity_json": str(rep_dir / "quantity_building.json"),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            d_b = project_delivery.build_delivery(root, report_dir=rep_dir, plan=b_path, profile=prof_b, skip=[3, 5, 6], with_quote=True, dry_run=True)
            return d_f1["ready"], d_b["ready"]

    check("仅二层盘上新增柱子未同步到整楼时双入口均拦截", run_col_case(True, False), (False, False))
    check("仅二层盘上撤除柱子未同步到整楼时双入口均拦截", run_col_case(False, True), (False, False))
    check("二层与整楼同步为有柱时双入口均通过", run_col_case(True, True), (True, True))
    check("同步有柱后整层纯平移（+5000,+3000）仍通过双入口校验", run_col_case(True, True, embed_shift=(5000.0, 3000.0)), (True, True))


def test_round27_legacy_xlsx_pure_qty_and_manual_qty_consistency():
    section("第二十七轮：旧版 Excel 配纯工程量 JSON 缺轮廓拦截与手工数量口径统一")
    import copy
    import hashlib
    import json
    import time
    from openpyxl import load_workbook
    import build_web_report
    import plan_budget
    import project_delivery

    wall_prices = {
        "currency": "CNY",
        "items": [{"code": "W1", "name": "墙面乳胶漆", "basis": "wall_area_dry", "price": 100, "waste": 0.0}],
        "fees": [],
    }
    door_prices = {
        "currency": "CNY",
        "items": [{"code": "D1", "name": "平开门", "basis": "door_swing_count", "price": 500, "waste": 0.0}],
        "fees": [],
    }
    manual_prices = {
        "currency": "CNY",
        "items": [{"code": "W1", "name": "墙面乳胶漆", "basis": "wall_area_dry", "qty": 42, "price": 100, "waste": 0.0}],
        "fees": [],
    }

    def strip_new_meta(xlsx_path: Path, force_complete_label: bool = False):
        """模拟 0c80ddc 旧版工作簿：移除 _version 中的 quoteComplete/quoteLineMeta。"""
        wb = load_workbook(xlsx_path)
        ws = wb["_version"]
        keep = [
            (r[0], r[1])
            for r in ws.iter_rows(values_only=True)
            if r and r[0] not in ("quoteComplete", "quoteLineMeta")
        ]
        ws.delete_rows(1, ws.max_row)
        for row in keep:
            ws.append(list(row))
        ws.sheet_state = "hidden"
        if force_complete_label and "报价单" in wb.sheetnames:
            qws = wb["报价单"]
            for row in qws.iter_rows():
                for cell in row:
                    if isinstance(cell.value, str) and "报价不完整" in cell.value:
                        cell.value = "合计"
        wb.save(xlsx_path)

    def run_compat(rooms, prices_cfg, *, priced_json: bool, legacy_xlsx: bool = False, openings=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = {
                "schema": "design-agent/plan@1",
                "units": "mm",
                "level": 1,
                "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
                "walls": [
                    {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                ],
                "openings": list(openings or []),
                "columns": [],
                "rooms": rooms,
            }
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "兼容测试",
                "plan_file": str(p_path), "plan_sha256": hashlib.sha256(p_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices_cfg)
            bud = plan_budget.check_budget(plan, prices=prices_cfg, budget=10000)
            q_json = rep_dir / "quantity.json"
            q_xlsx = rep_dir / "quote.xlsx"
            payload = {
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": hashlib.sha256(p_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
            }
            if priced_json:
                qt_copy = copy.deepcopy(qt)
                if legacy_xlsx:
                    for ln in qt_copy["lines"]:
                        ln.pop("qtySource", None)
                payload["quote"] = qt_copy
            q_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(q_xlsx, p_path, res, qt)
            if legacy_xlsx:
                strip_new_meta(q_xlsx, force_complete_label=True)
            deck = rep_dir / "deck.json"
            html = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "兼容测试", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=True, dry_run=True)
            return qt["complete"], bud["status"], deliv["ready"], qt["total"]

    ok_room = {"id": "R1", "name": "卧室", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}
    empty_room = {"id": "R1", "name": "卧室", "polygon": [], "area_m2": 12.0, "confidence": "high"}
    missing_study = {"id": "R2", "name": "书房", "polygon": [], "area_m2": 8.0, "confidence": "high"}
    door_op = [{"id": "D1", "type": "door", "style": "swing", "wall": "W1", "offset": 1000, "width": 900, "height": 2100, "sill": 0}]

    # 1. P1：旧版无 quoteLineMeta Excel：纯工程量路径因缺少行级来源与导出数量统一拦截，带价 JSON 路径按轮廓与明细核对放行合法项
    check("旧版 Excel 配纯工程量 JSON（唯一卧室缺轮廓）被拦截",
          run_compat([empty_room], wall_prices, priced_json=False, legacy_xlsx=True)[2],
          False)
    check("旧版 Excel 配纯工程量 JSON（正常卧室+缺轮廓书房）被拦截",
          run_compat([ok_room, missing_study], wall_prices, priced_json=False, legacy_xlsx=True)[2],
          False)
    check("旧版无 quoteLineMeta Excel 配纯工程量 JSON（缺轮廓平开门与正常卧室）均要求新版重建或带价 JSON",
          (run_compat([empty_room], door_prices, priced_json=False, legacy_xlsx=True, openings=door_op)[2],
           run_compat([ok_room], wall_prices, priced_json=False, legacy_xlsx=True)[2]),
          (False, False))
    check("旧版 Excel 配带价 JSON（缺轮廓仅按平开门计价与正常卧室）均正常通过",
          (run_compat([empty_room], door_prices, priced_json=True, legacy_xlsx=True, openings=door_op),
           run_compat([ok_room], wall_prices, priced_json=True, legacy_xlsx=True)),
          ((True, "satisfied", True, 500.0), (True, "satisfied", True, 4200.0)))

    # 2. P2：当前版本手工指定 qty=42 时，计价/预算/带报价 JSON/纯工程量 JSON 四端口径完全一致（均通过 4200 元）
    new_priced_manual = run_compat([empty_room], manual_prices, priced_json=True, legacy_xlsx=False)
    new_pure_manual = run_compat([empty_room], manual_prices, priced_json=False, legacy_xlsx=False)
    check("手工指定 qty=42 时计价/预算/带价与纯量双入口口径一致（均通过 4200 元）",
          (new_priced_manual, new_pure_manual),
          ((True, "satisfied", True, 4200.0), (True, "satisfied", True, 4200.0)))

    # 旧版缺少 qtySource 与 quoteLineMeta 的手工表：带价与纯量双入口均一致拦截要求按新版重建
    old_priced_manual = run_compat([empty_room], manual_prices, priced_json=True, legacy_xlsx=True)
    old_pure_manual = run_compat([empty_room], manual_prices, priced_json=False, legacy_xlsx=True)
    check("旧版无来源标记的手工数量在带价与纯量双入口一致拦截",
          (old_priced_manual[2], old_pure_manual[2]),
          (False, False))


def test_round28_large_quote_meta_chunking_and_whitespace():
    section("第二十八轮：大报价表数量来源分块防截断与项目名称首尾空白兼容")
    import hashlib
    import json
    import time
    from openpyxl import load_workbook
    import build_web_report
    import pipeline_status as ps
    import project_delivery

    def build_and_deliver(prices_cfg, *, priced_json: bool, mutate_xlsx=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = {
                "schema": "design-agent/plan@1",
                "units": "mm",
                "level": 1,
                "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
                "walls": [
                    {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                ],
                "openings": [],
                "columns": [],
                "rooms": [{"id": "R1", "name": "卧室", "polygon": [], "area_m2": 12.0, "confidence": "high"}],
            }
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "大报价表测试",
                "plan_file": str(p_path), "plan_sha256": hashlib.sha256(p_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices_cfg)
            q_json = rep_dir / "quantity.json"
            q_xlsx = rep_dir / "quote.xlsx"
            payload = {
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": hashlib.sha256(p_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
            }
            if priced_json:
                payload["quote"] = qt
            q_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(q_xlsx, p_path, res, qt)
            if mutate_xlsx:
                mutate_xlsx(q_xlsx)
            meta = ps._quote_version(q_xlsx) or {}
            wb = load_workbook(q_xlsx, read_only=True, data_only=True)
            max_cell_len = max(
                (len(v) for row in wb["_version"].iter_rows(values_only=True) for v in row if isinstance(v, str)),
                default=0,
            )
            wb.close()
            parsed_meta = json.loads(meta["quoteLineMeta"]) if isinstance(meta.get("quoteLineMeta"), str) else None
            deck = rep_dir / "deck.json"
            html = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "大报价表测试", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=True, dry_run=True)
            return deliv["ready"], qt["total"], max_cell_len, len(parsed_meta) if isinstance(parsed_meta, list) else -1, meta.get("quoteLineMetaChunks")

    # 1. P2：420 项大报价表（远超 32,767 字符上限）分块写入、完整读回且双交付路径均通过
    large_items = [{"code": "W01", "name": "干区墙面乳胶漆", "basis": "wall_area_dry", "qty": 42, "price": 100, "waste": 0.0}]
    for i in range(1, 420):
        large_items.append({"code": f"AUX-{i:04d}", "name": f"定制辅材包干项目编号{i:04d}", "basis": "lump_sum", "price": 1, "waste": 0.0})
    large_prices = {"currency": "CNY", "items": large_items, "fees": []}

    r_large_pure = build_and_deliver(large_prices, priced_json=False)
    r_large_priced = build_and_deliver(large_prices, priced_json=True)
    check("420 项大报价表分块写入（单格 <= 24000 字符）、完整读回 420 项且纯量/带价双路径通过",
          (r_large_pure[0], r_large_priced[0], r_large_pure[1], r_large_pure[2] <= 24000,
           r_large_pure[3], (r_large_pure[4] or 0) >= 2),
          (True, True, 4619.0, True, 420, True))

    # 篡改某个分块内容破坏 SHA-256 完整性 -> 缺轮廓平面必须拦截
    def _corrupt_chunk(xlsx_path: Path):
        wb = load_workbook(xlsx_path)
        ws = wb["_version"]
        for row in ws.iter_rows():
            if row[0].value == "quoteLineMeta_0" and isinstance(row[1].value, str):
                row[1].value = row[1].value + " "
        wb.save(xlsx_path)

    r_corrupt = build_and_deliver(large_prices, priced_json=False, mutate_xlsx=_corrupt_chunk)
    check("大报价表分块元数据被篡改导致校验失败时拦截交付",
          (r_corrupt[0], r_corrupt[3]),
          (False, -1))

    # 2. P2：项目名带尾部/首部空格时，纯量与带价双路径均正常通过（4200 元）
    space_prices = {
        "currency": "CNY",
        "items": [{"code": " W01 ", "name": " 乳胶漆 ", "basis": "wall_area_dry", "qty": 42, "price": 100, "waste": 0.0}],
        "fees": [],
    }
    r_sp_pure = build_and_deliver(space_prices, priced_json=False)
    r_sp_priced = build_and_deliver(space_prices, priced_json=True)
    check("项目名称与编号带首尾空格时纯量与带价双路径均正常通过（4200 元）",
          (r_sp_pure[0], r_sp_priced[0], r_sp_pure[1], r_sp_priced[1]),
          (True, True, 4200.0, 4200.0))

    # 真实项目名称差异仍严格拦截（不能因去空格而放宽名称校验）
    def _rename_item(xlsx_path: Path):
        wb = load_workbook(xlsx_path)
        ws = wb["报价单"]
        for row in ws.iter_rows():
            for cell in row:
                if isinstance(cell.value, str) and cell.value.strip() == "乳胶漆":
                    cell.value = "腻子"
        wb.save(xlsx_path)

    r_renamed = build_and_deliver(space_prices, priced_json=True, mutate_xlsx=_rename_item)
    check("工作簿中真实项目名称被改动（乳胶漆→腻子）时仍严格拦截",
          r_renamed[0],
          False)

    # 3. P2：规格含 '吊杆长度L=1200mm' 且 '=' 恰好落在第 24,001 字符（quoteLineMeta_1 开头）时不得误判为公式
    eq_items = [{"code": "W01", "name": "干区墙面乳胶漆", "basis": "wall_area_dry", "qty": 42, "price": 100, "waste": 0.0}]
    for i in range(1, 312):
        eq_items.append({"code": f"A{i:03d}", "name": f"吊顶包干辅材项目{i:03d}", "basis": "lump_sum", "price": 1, "waste": 0.0})
    # 计算前置长度，精确把 '=' 对齐到索引 24000（第 24,001 个字符，即第 2 个分块的第一个字符）
    probe_meta = [
        {
            "code": it["code"],
            "name": it["name"],
            "basis": it["basis"],
            "qtySource": "manual" if "qty" in it else "lump_sum",
            "qty": float(it.get("qty", 1)),
        }
        for it in eq_items
    ]
    prefix_len = len(json.dumps(probe_meta, ensure_ascii=False, separators=(",", ":"))) - 1  # 去掉末尾 ']'
    # 下一项序列化形态：,{"code":"E312","name":"<pad>吊杆长度L=1200mm","basis":"lump_sum","qtySource":"lump_sum"}
    entry_prefix = ',{"code":"E312","name":"'
    target_before_eq = "吊杆长度L"
    pad_len = 24000 - (prefix_len + len(entry_prefix) + len(target_before_eq))
    while pad_len < 0:
        eq_items.pop()
        probe_meta.pop()
        prefix_len = len(json.dumps(probe_meta, ensure_ascii=False, separators=(",", ":"))) - 1
        pad_len = 24000 - (prefix_len + len(entry_prefix) + len(target_before_eq))
    eq_items.append({"code": "E312", "name": ("甲" * pad_len) + "吊杆长度L=1200mm", "basis": "lump_sum", "price": 1, "waste": 0.0})
    while len(eq_items) < 400:
        idx = len(eq_items)
        eq_items.append({"code": f"B{idx:03d}", "name": f"常规辅材包干{idx:03d}", "basis": "lump_sum", "price": 1, "waste": 0.0})
    eq_prices = {"currency": "CNY", "items": eq_items, "fees": []}

    eq_cell_check = {}
    def _inspect_eq_chunk(xlsx_path: Path):
        wb_f = load_workbook(xlsx_path, read_only=False, data_only=False)
        ws_f = wb_f["_version"]
        for row in ws_f.iter_rows():
            if row[0].value == "quoteLineMeta_1":
                eq_cell_check["data_type"] = row[1].data_type
                eq_cell_check["raw_prefix"] = str(row[1].value or "")[:7]
        wb_f.close()
        wb_d = load_workbook(xlsx_path, read_only=True, data_only=True)
        for row in wb_d["_version"].iter_rows(values_only=True):
            if row and row[0] == "quoteLineMeta_1":
                eq_cell_check["data_only_prefix"] = str(row[1] or "")[:7] if isinstance(row[1], str) else None
        wb_d.close()

    r_eq_pure = build_and_deliver(eq_prices, priced_json=False, mutate_xlsx=_inspect_eq_chunk)
    r_eq_priced = build_and_deliver(eq_prices, priced_json=True)
    check("规格中 '=' 恰好位于 quoteLineMeta_1 开头时以纯文本写入、data_only 可读回且纯量/带价双路径通过",
          (eq_cell_check.get("data_type"), eq_cell_check.get("raw_prefix"), eq_cell_check.get("data_only_prefix"),
           r_eq_pure[0], r_eq_priced[0], r_eq_pure[3], r_eq_pure[1]),
          ("s", "=1200mm", "=1200mm", True, True, 400, 4599.0))


def test_round29_excel_waste_formula_and_invalid_price_guard():
    section("第二十九轮：Excel 损耗率公式/文本拦截与纯量路径零价/负单价逐行拦截")
    import hashlib
    import json
    import time
    from openpyxl import load_workbook
    import build_web_report
    import project_delivery

    base_prices = {
        "currency": "CNY",
        "items": [
            {"code": "W01", "name": "乳胶漆", "basis": "wall_area_dry", "price": 100, "waste": 0.0},
            {"code": "A01", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0},
        ],
        "fees": [{"name": "管理费", "rate": 0.05}],
    }

    def run_cell_edit(cell_addr, new_val, *, priced_json: bool, prices_cfg=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = {
                "schema": "design-agent/plan@1",
                "units": "mm",
                "level": 1,
                "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
                "walls": [
                    {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                    {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                ],
                "openings": [],
                "columns": [],
                "rooms": [{"id": "R1", "name": "卧室", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}],
            }
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "报价核验",
                "plan_file": str(p_path), "plan_sha256": hashlib.sha256(p_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices_cfg or base_prices)
            q_json = rep_dir / "quantity.json"
            q_xlsx = rep_dir / "quote.xlsx"
            payload = {
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": hashlib.sha256(p_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
            }
            if priced_json:
                payload["quote"] = qt
            q_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(q_xlsx, p_path, res, qt)
            if cell_addr is not None:
                wb = load_workbook(q_xlsx)
                wb["报价单"][cell_addr] = new_val
                wb.save(q_xlsx)
            deck = rep_dir / "deck.json"
            html = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "报价核验", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html))
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=True, dry_run=True)
            reasons = "；".join(m.get("reason", "") for m in deliv.get("mismatched") or [])
            return deliv["ready"], reasons

    # 1. P1：损耗率单元格 G4 为公式 '=0.05' / 文本 '待核' / 负数 -0.05 -> 带价与纯量双路径均拦截并指明行号与列
    r_wf_pr = run_cell_edit("G4", "=0.05", priced_json=True)
    r_wf_pu = run_cell_edit("G4", "=0.05", priced_json=False)
    r_wt_pr = run_cell_edit("G4", "待核", priced_json=True)
    r_wt_pu = run_cell_edit("G4", "待核", priced_json=False)
    r_wn_pu = run_cell_edit("G4", -0.05, priced_json=False)
    r_wblank_pu = run_cell_edit("G4", None, priced_json=False)
    r_wnum_pu = run_cell_edit("G4", 0.05, priced_json=False)
    r_wnum_pr = run_cell_edit("G4", 0.05, priced_json=True)
    check("损耗率为公式 '=0.05' 或文本 '待核' 或负数时双路径均拦截并指出报价单行号与损耗率列",
          (r_wf_pr[0], r_wf_pu[0], r_wt_pr[0], r_wt_pu[0], r_wn_pu[0],
           "第 4 行" in r_wf_pr[1] and "损耗率" in r_wf_pr[1],
           "第 4 行" in r_wt_pu[1] and "损耗率" in r_wt_pu[1]),
          (False, False, False, False, False, True, True))
    check("损耗率真正空白沿用 0 放行；纯量路径合法改数值 0.05 放行，带价路径不一致拦截",
          (r_wblank_pu[0], r_wnum_pu[0], r_wnum_pr[0]),
          (True, True, False))

    # 2. P1：纯量路径下部分单价为 0 / 负单价 -10 / 清空均拦截并指明异常行；合法改大正单价放行
    r_p0_pu = run_cell_edit("H4", 0, priced_json=False)
    r_pneg_pu = run_cell_edit("H4", -10, priced_json=False)
    r_pblank_pu = run_cell_edit("H4", None, priced_json=False)
    r_ppos_pu = run_cell_edit("H4", 120, priced_json=False)
    check("纯量路径单价为 0 / -10 / 空白时均拦截并指出行号与项目，合法正单价 120 放行",
          (r_p0_pu[0], r_pneg_pu[0], r_pblank_pu[0], r_ppos_pu[0],
           "第 4 行" in r_pneg_pu[1] and "乳胶漆" in r_pneg_pu[1],
           "第 4 行" in r_p0_pu[1] and "乳胶漆" in r_p0_pu[1]),
          (False, False, False, True, True, True))

    # 3. 费用行费率为未求值公式或负数时同样拦截（G7 为管理费行）
    r_fee_formula = run_cell_edit("G7", "=0.08", priced_json=False)
    r_fee_neg = run_cell_edit("G7", -0.05, priced_json=False)
    check("费用行费率为公式或负数时同样拦截",
          (r_fee_formula[0], r_fee_neg[0]),
          (False, False))


def test_round30_json_numeric_validation_alt_waste_and_auto_qty():
    section("第三十轮：JSON 报价统一数值校验、替代项负损耗拦截与纯量手改 auto 数量检测")
    import hashlib
    import json
    import time
    from openpyxl import load_workbook
    import build_web_report
    import plan_budget
    import project_delivery

    def make_plan():
        return {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "level": 1,
            "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
            ],
            "openings": [],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}],
        }

    def run_case(prices_cfg, *, with_quote: bool, priced_json: bool = True, cell_edit=None, forge_quote=None, alternatives=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = make_plan()
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "数值一致性核验",
                "plan_file": str(p_path), "plan_sha256": hashlib.sha256(p_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices_cfg)
            if forge_quote is not None:
                forge_quote(qt)
            budget_res = plan_budget.check_budget(plan, prices_cfg, budget=1500, alternatives=alternatives)
            q_json = rep_dir / "quantity.json"
            payload = {
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": hashlib.sha256(p_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
            }
            if priced_json:
                payload["quote"] = qt
            q_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            if with_quote:
                q_xlsx = rep_dir / "quote.xlsx"
                pq.write_xlsx(q_xlsx, p_path, res, qt)
                if cell_edit is not None:
                    wb = load_workbook(q_xlsx)
                    sheet_name, addr, val = cell_edit
                    if sheet_name == "_version" and addr == "quoteLineMeta":
                        ws_v = wb["_version"]
                        for r_idx in range(1, ws_v.max_row + 1):
                            if ws_v.cell(r_idx, 1).value == "quoteLineMeta":
                                ws_v.cell(r_idx, 2).value = val
                                break
                    else:
                        wb[sheet_name][addr] = val
                    wb.save(q_xlsx)
            deck = rep_dir / "deck.json"
            html_path = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "数值一致性核验", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html_path))
            html_text = html_path.read_text(encoding="utf-8")
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=with_quote, dry_run=True)
            reasons = "；".join(m.get("reason", "") for m in deliv.get("mismatched") or [])
            return qt, budget_res, html_text, deliv["ready"], reasons

    base_prices = {
        "currency": "CNY",
        "items": [
            {"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0},
            {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0},
        ],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }

    # 1. P1：源价表负手工量 / 负系数 / 负损耗 / 负费率在生成、预算、网页、JSON-only 交付和 XLSX 交付全面拦截
    bad_variants = [
        ("neg_qty", {"currency": "CNY", "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "qty": -12, "price": 100, "waste": 0.0}, {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0}], "fees": [{"name": "管理费", "rate": 0.08}]}),
        ("neg_factor", {"currency": "CNY", "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "factor": -1, "price": 100, "waste": 0.0}, {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0}], "fees": [{"name": "管理费", "rate": 0.08}]}),
        ("neg_waste", {"currency": "CNY", "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": -0.2}, {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0}], "fees": [{"name": "管理费", "rate": 0.08}]}),
        ("neg_fee", {"currency": "CNY", "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0}, {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0}], "fees": [{"name": "管理费", "rate": -0.08}]}),
    ]
    for label, cfg in bad_variants:
        qt, b_res, html_txt, ready_json, reasons_json = run_case(cfg, with_quote=False)
        _qt2, _b2, _h2, ready_xlsx, _rx = run_case(cfg, with_quote=True)
        check(f"异常源输入 {label}：报价不完整、预算不判满足、网页不标估算总造价且双交付路径均拦截",
              (qt["complete"], b_res["status"], b_res["satisfied"],
               "估算总造价" in html_txt, "¥ -972" in html_txt,
               ready_json, ready_xlsx, bool(reasons_json)),
              (False, "incomplete", False, False, False, False, False, True))

    # 2. 伪造旧版 JSON（强行置 complete=True 但存在负数量/负合计或篡改合计）仍被 JSON-only 交付和网页拦截
    def forge_neg(q):
        q["complete"] = True
        q["missing"] = []
        q["lines"][0]["qty"] = -12
        q["lines"][0]["amount"] = -1200.0
        q["subtotal"] = -900.0
        q["total"] = -972.0

    def forge_total(q):
        q["total"] = 100.0

    _fq1, _fb1, html_forged, ready_forged_neg, reasons_forged_neg = run_case(base_prices, with_quote=False, forge_quote=forge_neg)
    _fq2, _fb2, _h_ft, ready_forged_tot, reasons_forged_tot = run_case(base_prices, with_quote=False, forge_quote=forge_total)
    check("伪造 complete=True 负值或篡改合计的旧 JSON 仍被 JSON-only 交付拦截且网页不显示负造价",
          (ready_forged_neg, ready_forged_tot, "估算总造价" in html_forged, "¥ -972" in html_forged,
           "异常数值" in reasons_forged_neg, "不一致" in reasons_forged_tot),
          (False, False, False, False, True, True))

    # 3. P2：替代方案负损耗率被标记不可用且不推荐；合法降价替代项正常推荐
    alt_neg = [{"id": "A_NEG", "name": "负损耗伪替代", "code": "F01", "price": 100, "waste": -0.2, "impact": "测试"}]
    alt_ok = [{"id": "A_OK", "name": "降价合规替代", "code": "F01", "price": 90, "waste": 0.0, "impact": "达标"}]
    _q_an, b_neg, _h_an, ready_an, _r_an = run_case(base_prices, with_quote=False, alternatives=alt_neg)
    _q_ao, b_ok, _h_ao, ready_ao, _r_ao = run_case(base_prices, with_quote=False, alternatives=alt_ok)
    check("替代方案负损耗率不可用且不压减预算缺口，合法降价替代项正常推荐",
          (b_neg["alternatives"][0]["applicable"], b_neg["alternatives"][0].get("requires_confirmation"),
           len(b_neg["recommended"]), b_neg["remaining_gap"], ready_an,
           b_ok["recommended"][0]["price"], b_ok["projected_total"], b_ok["remaining_gap"], ready_ao),
          (False, True, 0, 120.0, True, 90, 1490.4, 0.0, True))

    # 4. P2：纯工程量 + 工作簿交付时手改 auto 工程量被拦截；合法 factor=2 和 manual qty=5 均放行
    _q5, _b5, _h5, ready_edit5, reason_edit5 = run_case(base_prices, with_quote=True, priced_json=False, cell_edit=("报价单", "F4", 5))
    _q0, _b0, _h0, ready_edit0, reason_edit0 = run_case(base_prices, with_quote=True, priced_json=False, cell_edit=("报价单", "F4", 0))
    _qm, _bm, _hm, ready_bad_meta, reason_bad_meta = run_case(base_prices, with_quote=True, priced_json=False, cell_edit=("_version", "quoteLineMeta", "broken-json"))
    factor_prices = {"currency": "CNY", "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "factor": 2, "price": 100, "waste": 0.0}, {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0}], "fees": [{"name": "管理费", "rate": 0.08}]}
    manual_prices = {"currency": "CNY", "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "qty": 5, "price": 100, "waste": 0.0}, {"code": "A01", "name": "辅材包干", "basis": "lump_sum", "price": 300, "waste": 0.0}], "fees": [{"name": "管理费", "rate": 0.08}]}
    _qf, _bf, _hf, ready_factor, _rf = run_case(factor_prices, with_quote=True, priced_json=False)
    _qu, _bu, _hu, ready_manual, _ru = run_case(manual_prices, with_quote=True, priced_json=False)
    check("纯量工作簿手改 auto 工程量（5/0）或损坏 quoteLineMeta 均拦截，合法 factor=2 与 manual=5 均放行",
          (ready_edit5, ready_edit0, "auto" in reason_edit5, "auto" in reason_edit0,
           ready_bad_meta, "quoteLineMeta" in reason_bad_meta, ready_factor, ready_manual),
          (False, False, True, True, False, True, True, True))


def test_round31_unified_quote_completeness_total_and_legacy_auto_qty():
    section("第三十一轮：报价完整性跨模块统一、缺合计拦截与旧版无导出数量工作簿防绕过")
    import hashlib
    import json
    import time
    from openpyxl import load_workbook
    import build_web_report
    import pipeline_status as ps
    import project_delivery

    def make_plan():
        return {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "level": 1,
            "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
            ],
            "openings": [],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}],
        }

    def run_doc_case(prices_cfg, mutate_quote=None, *, with_quote=False, priced_json=True, mutate_xlsx=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = make_plan()
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "一致性核验",
                "plan_file": str(p_path), "plan_sha256": hashlib.sha256(p_path.read_bytes()).hexdigest(),
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices_cfg)
            if mutate_quote is not None:
                mutate_quote(qt)
            q_json = rep_dir / "quantity.json"
            payload = {
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": hashlib.sha256(p_path.read_bytes()).hexdigest()},
                "parameters": res["parameters"],
                "quantities": res,
            }
            if priced_json:
                payload["quote"] = qt
            q_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            if with_quote:
                q_xlsx = rep_dir / "quote.xlsx"
                pq.write_xlsx(q_xlsx, p_path, res, qt)
                if mutate_xlsx is not None:
                    mutate_xlsx(q_xlsx)
            deck = rep_dir / "deck.json"
            html_path = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "一致性核验", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")
            time.sleep(0.02)
            build_web_report.build_html(deck, out_override=str(html_path))
            html_txt = html_path.read_text(encoding="utf-8")
            insp = ps.inspect(rep_dir, p_path, prof, skip={3, 5, 6}, with_quote=with_quote)
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=with_quote, dry_run=True)
            reasons = "；".join(m.get("reason", "") for m in deliv.get("mismatched") or [])
            return {
                "stage4": insp["stages"][3]["done"],
                "ready": deliv["ready"],
                "has_est": "估算总造价" in html_txt,
                "has_partial": "已计价小计（报价不完整）" in html_txt,
                "reasons": reasons,
            }

    clean_prices = {
        "currency": "CNY",
        "items": [
            {"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0},
            {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0},
        ],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }
    unknown_basis_prices = {
        "currency": "CNY",
        "items": [
            {"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0},
            {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0},
            {"code": "F02", "name": "地面找平", "basis": "floor_areas_all", "price": 50, "waste": 0.0},
        ],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }

    # 1. P1：缺项报价改 complete 为 True / "false" / 删除标记，阶段 4、网页与最终交付全部一致拦截
    def set_true(q): q["complete"] = True
    def set_str_false(q): q["complete"] = "false"
    def del_complete(q): q.pop("complete", None)

    for label, mut in [("orig_false", None), ("flag_true", set_true), ("flag_str_false", set_str_false), ("no_flag", del_complete)]:
        r = run_doc_case(unknown_basis_prices, mut)
        check(f"缺项报价 {label}：阶段 4、网页标题与最终归档统一判定不完整并拦截",
              (r["stage4"], r["ready"], r["has_est"], r["has_partial"]),
              (False, False, False, True))

    # 2. P2：带价 JSON 删除 total / total=None / 删除全部金额字段均拦截且网页标示不完整；合法字符串数字 total='1620' 正常放行
    def del_total(q): q.pop("total", None)
    def null_total(q): q["total"] = None
    def del_all_amounts(q):
        for ln in q["lines"] + q["fees"]:
            ln.pop("amount", None)
        q.pop("subtotal", None)
        q.pop("total", None)
    def str_total(q): q["total"] = "1620"

    r_no_tot = run_doc_case(clean_prices, del_total)
    r_null_tot = run_doc_case(clean_prices, null_total)
    r_no_amts = run_doc_case(clean_prices, del_all_amounts)
    r_str_tot = run_doc_case(clean_prices, str_total)
    check("缺失/空值合计 JSON 在阶段 4、网页与归档均拦截，合法字符串数值 '1620' 正常放行",
          (r_no_tot["stage4"], r_no_tot["ready"], r_no_tot["has_partial"],
           r_null_tot["stage4"], r_null_tot["ready"], r_null_tot["has_partial"],
           r_no_amts["stage4"], r_no_amts["ready"], r_no_amts["has_partial"],
           r_str_tot["stage4"], r_str_tot["ready"], r_str_tot["has_est"]),
          (False, False, True, False, False, True, False, False, True, True, True, True))

    # 3. P2：旧版工作簿（quoteLineMeta 缺少 qty）配纯工程量 JSON 时拦截 auto 行，配带价 JSON 或纯手工行正常校验放行
    def make_legacy_xlsx(edit_f4=None):
        def _mut(xlsx_path: Path):
            wb = load_workbook(xlsx_path)
            ws_v = wb["_version"]
            for r_idx in range(1, ws_v.max_row + 1):
                if ws_v.cell(r_idx, 1).value == "quoteLineMeta":
                    meta_list = json.loads(ws_v.cell(r_idx, 2).value)
                    for item in meta_list:
                        item.pop("qty", None)
                    c = ws_v.cell(r_idx, 2)
                    c.value = json.dumps(meta_list, ensure_ascii=False, separators=(",", ":"))
                    c.data_type = "s"
                    break
            if edit_f4 is not None:
                wb["报价单"]["F4"] = edit_f4
            wb.save(xlsx_path)
        return _mut

    manual_prices = {
        "currency": "CNY",
        "items": [
            {"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "qty": 5, "price": 100, "waste": 0.0},
            {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0},
        ],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }
    r_leg_pure_qty = run_doc_case(clean_prices, with_quote=True, priced_json=False, mutate_xlsx=make_legacy_xlsx(edit_f4=0))
    r_leg_pure_clean = run_doc_case(clean_prices, with_quote=True, priced_json=False, mutate_xlsx=make_legacy_xlsx())
    r_leg_pure_manual = run_doc_case(manual_prices, with_quote=True, priced_json=False, mutate_xlsx=make_legacy_xlsx())
    r_leg_priced_clean = run_doc_case(clean_prices, with_quote=True, priced_json=True, mutate_xlsx=make_legacy_xlsx())
    r_leg_priced_qty = run_doc_case(clean_prices, with_quote=True, priced_json=True, mutate_xlsx=make_legacy_xlsx(edit_f4=5))
    check("旧版缺 qty 工作簿在纯量路径拦截 auto 行、放行 manual 行，在带价路径精确放行一致表并拦截手改表",
          (r_leg_pure_qty["ready"], r_leg_pure_qty["stage4"],
           r_leg_pure_clean["ready"], "quoteLineMeta.qty" in r_leg_pure_clean["reasons"],
           r_leg_pure_manual["ready"], r_leg_priced_clean["ready"], r_leg_priced_qty["ready"]),
          (False, False, False, True, True, True, False))


def test_round32_html_provenance_currency_and_premeta_legacy():
    section("第三十二轮：网页来源摘要防重存绕过、多币种显示与跨文件币种核验及无元数据旧表拦截")
    import hashlib
    import json
    import re
    import time
    from openpyxl import load_workbook
    import build_web_report
    import pipeline_status as ps
    import project_delivery

    def make_plan():
        return {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "level": 1,
            "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
            ],
            "openings": [],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}],
        }

    def run_flow(prices_json_cfg, prices_xlsx_cfg=None, *, html_mode="rebuild", priced_json=True, strip_line_meta=False, edit_f4=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            plans_dir.mkdir(parents=True)
            rep_dir.mkdir(parents=True)
            plan = make_plan()
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            p_sha = hashlib.sha256(p_path.read_bytes()).hexdigest()
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "跨文件一致性",
                "plan_file": str(p_path), "plan_sha256": p_sha,
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            q_json = rep_dir / "quantity.json"
            q_xlsx = rep_dir / "quote.xlsx"
            deck = rep_dir / "deck.json"
            html_path = rep_dir / "report.html"
            deck.write_text(json.dumps({
                "title": "跨文件一致性", "project_profile": str(prof),
                "plan_json": str(p_path), "quantity_json": str(q_json),
            }, ensure_ascii=False), encoding="utf-8")

            res = pq.compute(plan)
            if html_mode in ("earlier", "resaved", "rebuilt_after_change"):
                old_prices = {
                    "currency": "CNY",
                    "items": [
                        {"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0},
                        {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0},
                    ],
                    "fees": [{"name": "管理费", "rate": 0.08}],
                }
                old_qt = pq.price(res, old_prices)
                q_json.write_text(json.dumps({
                    "schema": "design-agent/quantity@1",
                    "source": {"plan": str(p_path.resolve()), "planSha256": p_sha},
                    "parameters": res["parameters"], "quantities": res, "quote": old_qt,
                }, ensure_ascii=False), encoding="utf-8")
                build_web_report.build_html(deck, out_override=str(html_path))
                old_html_bytes = html_path.read_bytes()
                time.sleep(0.03)

            qt_json = pq.price(res, prices_json_cfg)
            qt_xlsx = pq.price(res, prices_xlsx_cfg or prices_json_cfg)
            payload = {
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": p_sha},
                "parameters": res["parameters"], "quantities": res,
            }
            if priced_json:
                payload["quote"] = qt_json
            q_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(q_xlsx, p_path, res, qt_xlsx)
            if strip_line_meta or edit_f4 is not None:
                wb = load_workbook(q_xlsx)
                if strip_line_meta:
                    ws_v = wb["_version"]
                    keep = [
                        (r[0], r[1])
                        for r in ws_v.iter_rows(values_only=True)
                        if r and r[0] not in ("quoteLineMeta", "quoteLineMetaChunks", "quoteLineMetaCount", "quoteLineMetaSha256")
                    ]
                    ws_v.delete_rows(1, ws_v.max_row)
                    for row in keep:
                        ws_v.append(list(row))
                    ws_v.sheet_state = "hidden"
                if edit_f4 is not None:
                    wb["报价单"]["F4"] = edit_f4
                wb.save(q_xlsx)
                wb.close()

            if html_mode == "resaved":
                time.sleep(0.02)
                html_path.write_bytes(old_html_bytes)
            elif html_mode != "earlier":
                time.sleep(0.02)
                build_web_report.build_html(deck, out_override=str(html_path))

            html_txt = html_path.read_text(encoding="utf-8")
            m = re.search(r'估算总造价</div><div class="kpi-val">([^<]+)', html_txt)
            label = m.group(1) if m else None
            insp = ps.inspect(rep_dir, p_path, prof, skip={3, 5, 6}, with_quote=True)
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3, 5, 6], with_quote=True, dry_run=True)
            reasons = "；".join(item.get("reason", "") for item in deliv.get("mismatched") or [])
            return {
                "ready": deliv["ready"],
                "stage4": insp["stages"][3]["done"],
                "stage7": insp["stages"][6]["done"],
                "label": label,
                "reasons": reasons,
            }

    p_cny_100 = {
        "currency": "CNY",
        "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0},
                  {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0}],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }
    p_cny_200 = {
        "currency": "CNY",
        "items": [{"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 200, "waste": 0.0},
                  {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0}],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }
    p_usd = {**p_cny_100, "currency": "USD"}
    p_eur = {**p_cny_100, "currency": "EUR"}

    # 1. P1：旧网页重存（mtime 更新但内容摘要仍是旧报价 1620）在阶段 7 与交付均拦截；重建网页放行
    r_earlier = run_flow(p_cny_200, html_mode="earlier")
    r_resaved = run_flow(p_cny_200, html_mode="resaved")
    r_rebuilt = run_flow(p_cny_200, html_mode="rebuilt_after_change")
    check("旧网页不重存与原样重存均被内容摘要拦截，按新报价重建网页后正常放行",
          (r_earlier["ready"], r_earlier["stage7"],
           r_resaved["ready"], r_resaved["stage7"], "工程量/报价 JSON 已变更" in r_resaved["reasons"],
           r_rebuilt["ready"], r_rebuilt["stage7"], r_rebuilt["label"]),
          (False, False, False, False, True, True, True, "¥ 2,916"))

    # 2. P1：多币种网页显示正确符号且跨文件混币种（USD vs CNY）拦截
    r_cny = run_flow(p_cny_100)
    r_usd = run_flow(p_usd)
    r_eur = run_flow(p_eur)
    r_usd_cny = run_flow(p_usd, p_cny_100)
    r_cny_usd = run_flow(p_cny_100, p_usd)
    check("CNY/USD/EUR 网页分别显示 ¥/$ /€ 并正常归档，JSON 与 XLSX 混币种时均拦截",
          (r_cny["ready"], r_cny["label"], r_usd["ready"], r_usd["label"], r_eur["ready"], r_eur["label"],
           r_usd_cny["ready"], "币种" in r_usd_cny["reasons"],
           r_cny_usd["ready"], "币种" in r_cny_usd["reasons"]),
          (True, "¥ 1,620", True, "$ 1,620", True, "€ 1,620", False, True, False, True))

    # 3. P2：完全缺少 quoteLineMeta 的早期工作簿在纯量路径拦截（含手改 0㎡），带价路径放行一致表并拦截手改表
    r_old_pure_zero = run_flow(p_cny_100, priced_json=False, strip_line_meta=True, edit_f4=0)
    r_old_pure_clean = run_flow(p_cny_100, priced_json=False, strip_line_meta=True)
    r_old_priced_clean = run_flow(p_cny_100, priced_json=True, strip_line_meta=True)
    r_old_priced_zero = run_flow(p_cny_100, priced_json=True, strip_line_meta=True, edit_f4=0)
    check("无 quoteLineMeta 的早期工作簿在纯量路径要求重建或带价 JSON，带价路径精确放行一致表并拦截手改表",
          (r_old_pure_zero["ready"], r_old_pure_clean["ready"], "quoteLineMeta" in r_old_pure_clean["reasons"],
           r_old_priced_clean["ready"], r_old_priced_zero["ready"]),
          (False, False, True, True, False))


def test_round33_html_media_provenance_history_and_no_abs_paths():
    section("第三十三轮：网页内嵌图片摘要一致、历史备份网页不阻断与对外网页零本机绝对路径")
    import hashlib
    import json
    import os
    import re
    import shutil
    import time
    from PIL import Image
    import build_web_report
    import pipeline_status as ps
    import project_delivery
    import validate_web_report

    def make_png_bytes(color):
        import io
        buf = io.BytesIO()
        Image.new("RGB", (8, 8), color).save(buf, format="PNG")
        return buf.getvalue()

    img_a = make_png_bytes((220, 180, 120))
    img_b = make_png_bytes((90, 140, 200))

    def make_plan():
        return {
            "schema": "design-agent/plan@1",
            "units": "mm",
            "level": 1,
            "storey": {"level": 1, "height": 3000, "height_source": "user", "height_status": "confirmed"},
            "walls": [
                {"id": "W1", "start": [0, 0], "end": [4000, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W2", "start": [4000, 0], "end": [4000, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W3", "start": [4000, 3000], "end": [0, 3000], "thickness": 200, "height": 3000, "height_source": "storey"},
                {"id": "W4", "start": [0, 3000], "end": [0, 0], "thickness": 200, "height": 3000, "height_source": "storey"},
            ],
            "openings": [],
            "columns": [],
            "rooms": [{"id": "R1", "name": "客厅", "polygon": [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], "area_m2": 12.0, "confidence": "high"}],
        }

    prices = {
        "currency": "CNY",
        "items": [
            {"code": "F01", "name": "地面铺装", "basis": "floor_area_all", "price": 100, "waste": 0.0},
            {"code": "M001", "name": "安装辅材", "basis": "lump_sum", "price": 300, "waste": 0.0},
        ],
        "fees": [{"name": "管理费", "rate": 0.08}],
    }

    def run_media_case(mode):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plans_dir = root / ".design-agent" / "plans"
            rep_dir = root / ".design-agent" / "report"
            renders_dir = rep_dir / "renders"
            plans_dir.mkdir(parents=True)
            renders_dir.mkdir(parents=True)
            plan = make_plan()
            p_path = plans_dir / "solo.plan.json"
            p_path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
            p_sha = hashlib.sha256(p_path.read_bytes()).hexdigest()
            prof = rep_dir / "project.json"
            prof.write_text(json.dumps({
                "schema": "design-agent/project@1", "name": "图片摘要核验",
                "plan_file": str(p_path), "plan_sha256": p_sha,
                "storey_height_mm": 3000, "storey_height_source": "user", "storey_height_status": "confirmed",
            }, ensure_ascii=False), encoding="utf-8")
            res = pq.compute(plan)
            qt = pq.price(res, prices)
            q_json = rep_dir / "quantity.json"
            q_xlsx = rep_dir / "quote.xlsx"
            q_json.write_text(json.dumps({
                "schema": "design-agent/quantity@1",
                "source": {"plan": str(p_path.resolve()), "planSha256": p_sha},
                "parameters": res["parameters"], "quantities": res, "quote": qt,
            }, ensure_ascii=False), encoding="utf-8")
            pq.write_xlsx(q_xlsx, p_path, res, qt)

            mood = rep_dir / "moodboard.png"
            render = renders_dir / "view.png"
            analysis_img = rep_dir / "analysis.png"
            mood.write_bytes(img_a)
            render.write_bytes(img_a)
            analysis_img.write_bytes(img_a)

            deck = rep_dir / "deck.json"
            html_path = rep_dir / "report.html"
            deck_doc = {
                "title": "图片摘要核验",
                "project_profile": os.path.relpath(prof, rep_dir),
                "plan_json": os.path.relpath(p_path, rep_dir),
                "quantity_json": os.path.relpath(q_json, rep_dir),
                "moodboard": "moodboard.png",
                "renders": [{"path": "renders/view.png", "caption": "客厅"}],
                "analysis": [{"title": "动线分析", "bullets": ["动线清晰"], "image": "analysis.png"}],
            }
            deck.write_text(json.dumps(deck_doc, ensure_ascii=False), encoding="utf-8")
            build_web_report.build_html(deck, out_override=str(html_path))
            initial_html = html_path.read_bytes()

            older_src = root / "older_new_img.png"
            older_src.write_bytes(img_b)
            old_ts = html_path.stat().st_mtime - 60
            os.utime(older_src, (old_ts, old_ts))

            time.sleep(0.03)
            if mode == "render_resave":
                render.write_bytes(img_b)
                time.sleep(0.02)
                html_path.write_bytes(initial_html)
            elif mode == "render_copy2":
                shutil.copy2(older_src, render)
            elif mode == "mood_resave":
                mood.write_bytes(img_b)
                time.sleep(0.02)
                html_path.write_bytes(initial_html)
            elif mode == "mood_copy2":
                shutil.copy2(older_src, mood)
            elif mode == "analysis_copy2":
                shutil.copy2(older_src, analysis_img)
            elif mode == "render_rebuild":
                render.write_bytes(img_b)
                time.sleep(0.02)
                build_web_report.build_html(deck, out_override=str(html_path))
            elif mode in ("history_old", "history_latest"):
                backup = rep_dir / "report_previous.html"
                backup.write_bytes(initial_html)
                time.sleep(0.03)
                deck_doc["subtitle"] = "新版汇报"
                deck.write_text(json.dumps(deck_doc, ensure_ascii=False), encoding="utf-8")
                build_web_report.build_html(deck, out_override=str(html_path))
                if mode == "history_latest":
                    time.sleep(0.02)
                    backup.write_bytes(initial_html)

            val_errs = validate_web_report.validate(deck, html_path)
            insp = ps.inspect(rep_dir, p_path, prof, skip={3}, with_quote=True)
            deliv = project_delivery.build_delivery(root, report_dir=rep_dir, plan=p_path, profile=prof, skip=[3], with_quote=True, dry_run=True)
            html_txt = html_path.read_text(encoding="utf-8")
            prov = ps._html_provenance(html_path) or {}
            archived_sources = [f["source"] for f in deliv.get("files") or []]
            reasons = "；".join(item.get("reason", "") for item in deliv.get("mismatched") or [])
            return {
                "ready": deliv["ready"],
                "stage7": insp["stages"][6]["done"],
                "val_ok": not val_errs,
                "val_errs": "；".join(val_errs),
                "reasons": reasons,
                "html_txt": html_txt,
                "prov": prov,
                "archived_sources": archived_sources,
                "tmp_root": str(root.resolve()),
            }

    # 1. P1：替换效果图/意向图/分析图后重存旧网页或保留旧时间戳复制，网页校验、阶段 7 与归档三端统一拦截
    r_rr = run_media_case("render_resave")
    r_rc = run_media_case("render_copy2")
    r_mr = run_media_case("mood_resave")
    r_mc = run_media_case("mood_copy2")
    r_ac = run_media_case("analysis_copy2")
    r_ok = run_media_case("render_rebuild")
    check("替换效果图/意向图/分析图后重存旧网页或保留旧时间复制，校验/阶段7/交付全部拦截，重建后放行",
          (r_rr["ready"], r_rr["stage7"], r_rr["val_ok"], "效果图" in r_rr["reasons"],
           r_rc["ready"], r_rc["stage7"], r_rc["val_ok"], "效果图" in r_rc["reasons"],
           r_mr["ready"], r_mr["stage7"], r_mr["val_ok"], "风格意向图" in r_mr["reasons"],
           r_mc["ready"], r_mc["stage7"], r_mc["val_ok"], "风格意向图" in r_mc["reasons"],
           r_ac["ready"], r_ac["stage7"], r_ac["val_ok"], "分析图" in r_ac["reasons"],
           r_ok["ready"], r_ok["stage7"], r_ok["val_ok"]),
          (False, False, False, True,
           False, False, False, True,
           False, False, False, True,
           False, False, False, True,
           False, False, False, True,
           True, True, True))

    # 2. P2：目录内存在旧备份网页（早于新清单或晚于新网页重存）时，阶段 7 与归档统一放行正式网页且不归档备份
    r_ho = run_media_case("history_old")
    r_hl = run_media_case("history_latest")
    check("存在历史备份网页时阶段 7 与归档统一放行当前网页且不收入备份文件",
          (r_ho["ready"], r_ho["stage7"], any("report_previous.html" in s for s in r_ho["archived_sources"]),
           r_hl["ready"], r_hl["stage7"], any("report_previous.html" in s for s in r_hl["archived_sources"])),
          (True, True, False, True, True, False))

    # 3. P2：对外交付 HTML 的 daReportProvenance 不包含任何本机绝对路径
    prov_json = json.dumps(r_ok["prov"], ensure_ascii=False)
    has_abs_in_prov = bool(re.search(r'[A-Za-z]:[/\\]', prov_json)) or any(
        k in r_ok["prov"] for k in ("deck", "projectProfile", "plan", "codecheck", "quantity")
    )
    has_tmp_in_html = r_ok["tmp_root"] in r_ok["html_txt"] or r_ok["tmp_root"].replace("\\", "/") in r_ok["html_txt"]
    check("相对路径生成网页的来源摘要与源码均不暴露本机绝对路径",
          (has_abs_in_prov, has_tmp_in_html, len(r_ok["prov"].get("images") or [])),
          (False, False, 3))


if __name__ == "__main__":
    sys.exit(main())
