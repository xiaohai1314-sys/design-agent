# -*- coding: utf-8 -*-
"""参数化组件的纯布局数学（建模真实度第 2 项）：参数 → 零件表 + 关键尺寸。

不依赖 bpy，可独立单测（test_components_layout.py）。坐标约定（毫米）：
- X = 宽度方向（原点居中），Y = 进深方向，Z = 竖直向上，原点在组件底部中心；
- 每个零件 {name, size:(sx,sy,sz), center:(cx,cy,cz)}，可选 rot:(rx,ry,rz) 弧度；
- 返回 {parts: [...], key_dims: {...}, bbox: (sx,sy,sz)}，bbox 为整体包围盒尺寸。

SketchUp 线的 plan_components.rb 实现同一套数学（同参数名、同默认值），
两边口径以本文件为准。
"""
from __future__ import annotations

import math


def _part(name, size, center, rot=None):
    p = {'name': name, 'size': tuple(float(v) for v in size), 'center': tuple(float(v) for v in center)}
    if rot is not None:
        p['rot'] = tuple(float(v) for v in rot)
    return p


def _bbox(parts):
    xs = [p['center'][0] - p['size'][0] / 2 for p in parts] + [p['center'][0] + p['size'][0] / 2 for p in parts]
    ys = [p['center'][1] - p['size'][1] / 2 for p in parts] + [p['center'][1] + p['size'][1] / 2 for p in parts]
    zs = [p['center'][2] - p['size'][2] / 2 for p in parts] + [p['center'][2] + p['size'][2] / 2 for p in parts]
    return (max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))


# ---------------------------------------------------------------- 模数吸附
# 精度三缺口第 2 项：构建入口对智能体现给的 PARAMS 先吸附再生成零件，
# 改了哪些值逐项进构建报告（snap_params 的 changes），不许静默改数。
# 只吸附总体尺寸类参数；tread / frame / picket / clear 等构造标准值与
# max_riser 这类上限值不吸附，step_angle / total_angle 由级数反推、
# 吸附会破坏均分，同样不吸附。组件库自身的默认值不在 PARAMS 里，不受影响。
# 从尺寸数据文件来的参数是唯一数据源、原样使用不吸附（见 parametric_components）。
# 取整口径四舍五入（半数向上），与运行时 modularSnap.ts 同口径。
SNAP_DEFAULT_MODULUS = {'length': 100.0, 'height': 100.0, 'bay': 300.0, 'angle': 45.0}

SNAP_RULES = {
    'door': {'opening_w': ('length', None), 'opening_h': ('height', None)},
    'window': {'width': ('length', None), 'height': ('height', None), 'sill': ('height', None)},
    'stair': {'floor_h': ('height', None), 'width': ('length', None), 'flight_w': ('length', None)},
    'railing': {'length': ('bay', None)},
    'curtain_wall': {'width': ('bay', None), 'height': ('height', None),
                     'bay': ('bay', None), 'row_h': ('height', None)},
}


def _snap_half_up(value, modulus):
    if not modulus or modulus <= 0:
        return float(value)
    return round(math.floor(float(value) / modulus + 0.5) * modulus, 3)


def snap_length(value, modulus=100.0, enabled=True):
    """长度吸附到模数网格（默认 100）；enabled=False 原样返回。"""
    return _snap_half_up(value, modulus) if enabled else float(value)


def snap_height(value, modulus=100.0, enabled=True):
    """标高/层高吸附到模数网格（默认 100）；enabled=False 原样返回。"""
    return _snap_half_up(value, modulus) if enabled else float(value)


def snap_angle(deg, modulus=45.0, enabled=True):
    """角度吸附到 modulus 的倍数并归一到 [0, 360)。"""
    if not enabled:
        return float(deg)
    return _snap_half_up(deg, modulus) % 360.0


def snap_point(point, modulus=100.0, enabled=True):
    """坐标逐轴吸附到模数网格。"""
    if not enabled:
        return tuple(float(v) for v in point)
    return tuple(_snap_half_up(v, modulus) for v in point)


def snap_params(component, params, config=None):
    """按 SNAP_RULES 吸附一组参数，返回 (新参数, 变更清单)。

    config 可给 {'enabled': False} 整体关闭，或 {'length': m, 'height': m,
    'bay': m, 'angle': m} 覆盖各档模数。变更清单逐项
    {'param', 'kind', 'from', 'to', 'modulus'}，构建器原样写进返回报告。
    """
    out = dict(params)
    changes = []
    cfg = config or {}
    if cfg.get('enabled') is False:
        return out, changes
    rules = SNAP_RULES.get(component) or {}
    for name, (kind, rule_modulus) in rules.items():
        if name not in params:
            continue
        raw = params[name]
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            continue
        modulus = rule_modulus if rule_modulus is not None else cfg.get(kind, SNAP_DEFAULT_MODULUS[kind])
        snapped = snap_angle(raw, modulus) if kind == 'angle' else _snap_half_up(raw, modulus)
        if abs(snapped - float(raw)) > 1e-9:
            out[name] = snapped
            changes.append({'param': name, 'kind': kind, 'from': float(raw),
                            'to': snapped, 'modulus': float(modulus)})
    return out, changes


# ---------------------------------------------------------------- 门
def door_layout(opening_w=900.0, opening_h=2100.0, leaf_t=45.0, double=False,
                with_frame=True, frame_w=90.0, frame_d=140.0):
    """平开门：门套（两立柱+顶梁）+ 门扇（单/双扇）。间隙单边 3mm。"""
    parts = []
    if with_frame:
        jamb_h = opening_h + frame_w
        for side, sign in (('左', -1), ('右', 1)):
            parts.append(_part(f'门套立柱_{side}',
                               (frame_w, frame_d, jamb_h),
                               (sign * (opening_w / 2 + frame_w / 2), 0, jamb_h / 2)))
        parts.append(_part('门套顶梁',
                           (opening_w + 2 * frame_w, frame_d, frame_w),
                           (0, 0, opening_h + frame_w / 2)))
    leaf_h = opening_h - 6
    if double:
        leaf_w = opening_w / 2 - 4
        for i, sign in enumerate((-1, 1)):
            parts.append(_part(f'门扇_{i + 1}', (leaf_w, leaf_t, leaf_h),
                               (sign * (leaf_w / 2 + 1), 0, leaf_h / 2 + 3)))
        leaf_count = 2
    else:
        leaf_w = opening_w - 6
        parts.append(_part('门扇_1', (leaf_w, leaf_t, leaf_h), (0, 0, leaf_h / 2 + 3)))
        leaf_count = 1
    overall_w = opening_w + (2 * frame_w if with_frame else 0)
    overall_h = opening_h + (frame_w if with_frame else 0)
    return {'parts': parts, 'bbox': _bbox(parts),
            'key_dims': {'overall_w': overall_w, 'overall_h': overall_h,
                         'opening_w': opening_w, 'opening_h': opening_h,
                         'leaf_count': leaf_count}}


# ---------------------------------------------------------------- 窗
def window_layout(width=1500.0, height=1500.0, sill=900.0, kind='fixed',
                  frame=60.0, frame_d=100.0, glass_t=12.0, mullion_v=0):
    """窗：外框 + 玻璃；kind = fixed（固定）/ sliding（双轨推拉，两扇错层）/ floor（落地，sill 强制 0）。
    布局原点在窗台底（z=0 对应标高 sill），零件 z 为相对值，key_dims 给出 sill 供定位。"""
    if kind == 'floor':
        sill = 0.0
    parts = []
    # 外框四边
    parts.append(_part('窗框_下', (width, frame_d, frame), (0, 0, frame / 2)))
    parts.append(_part('窗框_上', (width, frame_d, frame), (0, 0, height - frame / 2)))
    for side, sign in (('左', -1), ('右', 1)):
        parts.append(_part(f'窗框_{side}', (frame, frame_d, height - 2 * frame),
                           (sign * (width / 2 - frame / 2), 0, height / 2)))
    inner_w = width - 2 * frame
    inner_h = height - 2 * frame
    if kind == 'sliding':
        sash_w = inner_w / 2 + frame / 2  # 两扇搭接一个框宽
        for i, (sign, y_off) in enumerate(((-1, -frame_d / 4), (1, frame_d / 4))):
            cx = sign * (inner_w / 4)
            parts.append(_part(f'推拉扇框_{i + 1}', (sash_w, 24, inner_h), (cx, y_off, height / 2)))
            parts.append(_part(f'推拉扇玻璃_{i + 1}', (sash_w - 2 * frame, glass_t, inner_h - 2 * frame),
                               (cx, y_off, height / 2)))
    else:
        for i in range(int(mullion_v)):
            x = -inner_w / 2 + inner_w * (i + 1) / (int(mullion_v) + 1)
            parts.append(_part(f'竖梃_{i + 1}', (frame * 0.8, frame_d * 0.8, inner_h), (x, 0, height / 2)))
        parts.append(_part('玻璃', (inner_w, glass_t, inner_h), (0, 0, height / 2)))
    return {'parts': parts, 'bbox': _bbox(parts),
            'key_dims': {'overall_w': width, 'overall_h': height, 'sill': sill,
                         'glass_w': inner_w, 'glass_h': inner_h, 'kind': kind}}


# ---------------------------------------------------------------- 楼梯
def _rail_segment(name, a, b, w=60.0, h=80.0):
    """两点间斜扶手段：盒体长轴对准 A→B（rot = 偏航 yaw + 俯仰 pitch）。
    螺旋/弧形/扇形转角的扶手以这种分段斜杆近似整圆弧/整扇面，逐段衔接。"""
    ax, ay, az = a
    bx, by, bz = b
    dx, dy, dz = bx - ax, by - ay, bz - az
    length = math.sqrt(dx * dx + dy * dy + dz * dz)
    yaw = math.atan2(dy, dx)
    pitch = math.atan2(dz, math.hypot(dx, dy))
    return _part(name, (length, w, h),
                 ((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2),
                 rot=(0.0, -pitch, yaw))


def _bbox_zrot(parts):
    """计入绕 Z 旋转的包围盒（扇形/螺旋/弧形踏步用）：足迹四角按 rot[2] 旋转取极值；
    绕 X/Y 的旋转忽略（与 _bbox 对扶手斜段的口径一致，属近似）。"""
    xs, ys, zs = [], [], []
    for p in parts:
        cx, cy, cz = p['center']
        sx, sy, sz = p['size']
        rz = p.get('rot', (0.0, 0.0, 0.0))[2]
        if rz:
            c, s = math.cos(rz), math.sin(rz)
            for dx in (-sx / 2, sx / 2):
                for dy in (-sy / 2, sy / 2):
                    xs.append(cx + dx * c - dy * s)
                    ys.append(cy + dx * s + dy * c)
        else:
            xs += [cx - sx / 2, cx + sx / 2]
            ys += [cy - sy / 2, cy + sy / 2]
        zs += [cz - sz / 2, cz + sz / 2]
    return (max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))


def _split_risers(n, specs):
    """总级数 n 按 specs 分配到各梯段：给了的照给，没给的均分（靠前梯段先取整、多分一级）。"""
    specs = list(specs)
    fixed = sum(s for s in specs if s is not None)
    open_idx = [i for i, s in enumerate(specs) if s is None]
    if not open_idx:
        if fixed != n:
            raise ValueError(f'梯段级数之和 {fixed} != 总级数 {n}')
        return specs
    remaining = n - fixed
    for j, i in enumerate(open_idx):
        slots = len(open_idx) - j
        v = -(-remaining // slots)  # ceil(remaining / slots)
        specs[i] = v
        remaining -= v
    if any(s < 1 for s in specs):
        raise ValueError(f'梯段级数分配不合法：{specs}（总级数 {n}）')
    return specs


def _ray_rect(a, x_max, y_min, y_max):
    """从原点沿角度 a 的射线到矩形 [0, x_max]×[y_min, y_max] 边界的距离（原点在左边界上）。
    扇形踏步按所在角度取转角区的实际可达长度，避免等长箱体戳出梯井。"""
    ts = []
    ca, sa = math.cos(a), math.sin(a)
    if ca > 1e-9:
        ts.append(x_max / ca)
    if sa > 1e-9:
        ts.append(y_max / sa)
    if sa < -1e-9:
        ts.append(y_min / sa)
    return min(ts) if ts else 0.0


def stair_layout(floor_h=3000.0, max_riser=175.0, tread=260.0, width=1050.0,
                 kind='straight', flight_w=550.0, well_gap=100.0, landing_d=None,
                 with_handrail=True, rail_h=900.0,
                 turn='landing', direction=None, risers1=None, risers2=None,
                 risers3=None, winder_count=3, inner_r=None, outer_r=None,
                 step_angle=None, total_angle=None, stair_gap=200.0):
    """楼梯：踏步按层高重排（级数 = ceil(层高/最大步高），实际步高 = 层高/级数）。

    kind: straight 直跑 / double 双跑 / quarter L 形转角 / three 三跑 /
          spiral 螺旋 / curved 弧形 / scissor 剪刀（同井两部双跑交错）。
    turn: landing 平台转角（默认）/ winder 扇形踏步转角（仅 double、quarter 生效）。
    direction: quarter 用 left（默认）/ right；spiral、curved 用 ccw（默认）/ cw。
    risers1/2/3: 各梯段级数，缺省自动分配（_split_risers）；扇形转角时
    winder_count 为扇形级数（risers1、risers2 都给了则扇形级数 = 总级数 - 两段之和）。
    spiral: inner_r 中心柱半径（默认 120）/ outer_r 外径（默认 1100）；
    curved: inner_r 内弧半径（默认 2400），外径 = inner_r + width。
    step_angle: 每级转角（度）；缺省由 total_angle（默认 360）/ 级数反推，
    curved 缺省按 tread / 中半径反推。scissor: stair_gap 为两梯间隔（默认 200）。

    踏步一律叠箱（每级从地面叠起，无踏板+梯梁结构做法，LI 已确认不需要）；
    扇形踏步以旋转箱体近似楔形（内窄外宽），螺旋/弧形/扇形扶手以分段斜杆近似，
    螺旋中心柱以双向方柱近似圆柱（零件体系只有盒体）。"""
    n = max(2, math.ceil(floor_h / max_riser))
    riser_h = floor_h / n
    parts = []
    key = {'risers': n, 'riser_h': round(riser_h, 2), 'tread': tread}
    bbox_val = None

    def add_steps(prefix, count, x0, y_center, dir_x, z_base_count, step_w):
        for i in range(count):
            top = riser_h * (z_base_count + i + 1)
            cx = x0 + dir_x * (i * tread + tread / 2)
            parts.append(_part(f'{prefix}踏步_{i + 1}', (tread, step_w, top),
                               (cx, y_center, top / 2)))

    def add_steps_y(prefix, count, y0, x_center, dir_y, z_base_count, step_w):
        for i in range(count):
            top = riser_h * (z_base_count + i + 1)
            cy = y0 + dir_y * (i * tread + tread / 2)
            parts.append(_part(f'{prefix}踏步_{i + 1}', (step_w, tread, top),
                               (x_center, cy, top / 2)))

    def add_handrail(prefix, count, x0, y_center, dir_x, z_base_count):
        if not with_handrail:
            return
        run = count * tread
        rise = riser_h * count
        length = math.hypot(run, rise)
        angle = math.atan2(rise, run)
        cx = x0 + dir_x * run / 2
        cz = riser_h * z_base_count + rise / 2 + rail_h
        parts.append(_part(f'{prefix}扶手', (length, 60, 80), (cx, y_center, cz),
                           rot=(0, -dir_x * angle, 0)))
        posts = max(2, int(run // 900) + 1)
        for i in range(posts):
            px = x0 + dir_x * (run * i / (posts - 1 if posts > 1 else 1))
            pz = riser_h * z_base_count + riser_h * count * (i / (posts - 1 if posts > 1 else 1))
            parts.append(_part(f'{prefix}扶手立柱_{i + 1}', (40, 40, rail_h),
                               (px, y_center, pz + rail_h / 2)))

    def add_handrail_y(prefix, count, y0, x_center, dir_y, z_base_count):
        if not with_handrail:
            return
        run = count * tread
        rise = riser_h * count
        length = math.hypot(run, rise)
        angle = math.atan2(rise, run)
        cy = y0 + dir_y * run / 2
        cz = riser_h * z_base_count + rise / 2 + rail_h
        parts.append(_part(f'{prefix}扶手', (60, length, 80), (x_center, cy, cz),
                           rot=(dir_y * angle, 0, 0)))
        posts = max(2, int(run // 900) + 1)
        for i in range(posts):
            frac = i / (posts - 1 if posts > 1 else 1)
            py = y0 + dir_y * run * frac
            pz = riser_h * z_base_count + riser_h * count * frac
            parts.append(_part(f'{prefix}扶手立柱_{i + 1}', (40, 40, rail_h),
                               (x_center, py, pz + rail_h / 2)))

    def add_fan_rail(prefix, pivot, radius, ang0, ang_step, count, z_base_count):
        # 扇形/弧线外缘扶手：各级边界采样（count+1 点），段间斜杆衔接 + 逐点立柱
        if not with_handrail:
            return
        px, py = pivot
        pts = []
        for k in range(count + 1):
            a = ang0 + ang_step * k
            pts.append((px + radius * math.cos(a), py + radius * math.sin(a),
                        riser_h * (z_base_count + k) + rail_h))
        for k in range(count):
            parts.append(_rail_segment(f'{prefix}扶手_{k + 1}', pts[k], pts[k + 1]))
        for k, (x, y, z) in enumerate(pts):
            parts.append(_part(f'{prefix}扶手立柱_{k + 1}', (40, 40, rail_h),
                               (x, y, z - rail_h / 2)))

    def add_winders(prefix, pivot, ang0, ang_step, count, z_base_count, reach, tang_w):
        # 扇形踏步：每级一个绕 Z 旋转的箱体，径向长度按 reach(角度) 取转角区实际边界
        px, py = pivot
        for i in range(count):
            a = ang0 + ang_step * (i + 0.5)
            top = riser_h * (z_base_count + i + 1)
            radial_len = reach(a) * 0.98
            d = radial_len / 2 - radial_len * 0.10
            parts.append(_part(f'{prefix}扇形踏步_{i + 1}',
                               (radial_len, tang_w, top),
                               (px + d * math.cos(a), py + d * math.sin(a), top / 2),
                               rot=(0, 0, a)))

    def resolve_winder():
        # 返回 (n1, w, n2)：risers1/risers2 都给了则 w = n - n1 - n2，否则 w = winder_count
        if risers1 is not None and risers2 is not None:
            w = n - risers1 - risers2
            if w < 1:
                raise ValueError(f'扇形级数 = 总级数 {n} - 两段 {risers1}+{risers2} < 1')
            return risers1, w, risers2
        w = int(winder_count)
        n1, n2 = _split_risers(n - w, [risers1, risers2])
        return n1, w, n2

    if kind == 'straight':
        add_steps('', n - 1, 0.0, 0.0, 1, 0, width)
        add_handrail('', n - 1, 0.0, -width / 2 + 30, 1, 0)
        key.update({'overall_w': width, 'total_run': round((n - 1) * tread, 2)})

    elif kind == 'double':
        total_w = 2 * flight_w + well_gap
        land_d = landing_d if landing_d else flight_w * 2 + well_gap
        y1 = -(well_gap / 2 + flight_w / 2)
        y2 = well_gap / 2 + flight_w / 2
        if turn == 'winder':
            n1, w, n2 = resolve_winder()
            run1 = n1 * tread
            add_steps('梯段一_', n1, 0.0, y1, 1, 0, flight_w)
            pivot = (run1, 0.0)
            r_walk = well_gap / 2 + flight_w / 2
            ang_step = math.pi / w
            add_winders('转角_', pivot, -math.pi / 2, ang_step, w, n1,
                        lambda a: _ray_rect(a, land_d, -total_w / 2, total_w / 2),
                        r_walk * ang_step + 80)
            add_steps('梯段二_', n2, run1 + land_d, y2, -1, n1 + w, flight_w)
            add_handrail('梯段一_', n1, 0.0, y1 - flight_w / 2 + 30, 1, 0)
            add_fan_rail('转角_', pivot, r_walk + flight_w / 2 - 30,
                         -math.pi / 2, ang_step, w, n1)
            add_handrail('梯段二_', n2, run1 + land_d, y2 + flight_w / 2 - 30, -1, n1 + w)
            key.update({'overall_w': total_w, 'flight1_risers': n1, 'flight2_risers': n2,
                        'winder_risers': w, 'turn': 'winder',
                        'total_run': round(run1 + land_d, 2)})
        else:
            n1, n2 = _split_risers(n, [risers1, risers2])
            run1 = (n1 - 1) * tread if n1 > 1 else tread
            # 第一段：n1 级（最后一级与平台同高，用平台代替）
            add_steps('梯段一_', n1 - 1, 0.0, y1, 1, 0, flight_w)
            land_top = riser_h * n1
            land_x = run1 + land_d / 2
            parts.append(_part('休息平台', (land_d, total_w, land_top),
                               (land_x, 0, land_top / 2)))
            # 第二段：从平台反向返回
            add_steps('梯段二_', n2, land_x + land_d / 2, y2, -1, n1, flight_w)
            add_handrail('梯段一_', max(1, n1 - 1), 0.0, y1 - flight_w / 2 + 30, 1, 0)
            add_handrail('梯段二_', n2, land_x + land_d / 2, y2 + flight_w / 2 - 30, -1, n1)
            key.update({'overall_w': total_w, 'flight1_risers': n1, 'flight2_risers': n2,
                        'landing_top': round(land_top, 2), 'total_run': round(land_x + land_d / 2, 2)})

    elif kind == 'quarter':
        fw = flight_w
        sgn = 1 if (direction or 'left') == 'left' else -1
        rail_y1 = -sgn * (fw / 2 - 30)  # 第一段扶手在转角外侧
        if turn == 'winder':
            n1, w, n2 = resolve_winder()
            run1 = n1 * tread
            add_steps('梯段一_', n1, 0.0, 0.0, 1, 0, fw)
            pivot = (run1, sgn * fw / 2)  # L 形凹角（转角圆心）
            ang0 = -sgn * math.pi / 2
            ang_step = sgn * (math.pi / 2) / w
            y_lo, y_hi = (-fw, 0.0) if sgn > 0 else (0.0, fw)
            add_winders('转角_', pivot, ang0, ang_step, w, n1,
                        lambda a: _ray_rect(a, fw, y_lo, y_hi),
                        (fw / 2) * abs(ang_step) + 80)
            add_steps_y('梯段二_', n2, sgn * fw / 2, run1 + fw / 2, sgn, n1 + w, fw)
            add_handrail('梯段一_', n1, 0.0, rail_y1, 1, 0)
            add_fan_rail('转角_', pivot, fw - 30, ang0, ang_step, w, n1)
            add_handrail_y('梯段二_', n2, sgn * fw / 2, run1 + fw - 30, sgn, n1 + w)
            key.update({'flight1_risers': n1, 'flight2_risers': n2, 'winder_risers': w,
                        'turn': 'winder', 'direction': 'left' if sgn > 0 else 'right'})
        else:
            n1, n2 = _split_risers(n, [risers1, risers2])
            land_d = landing_d if landing_d else fw
            run1 = (n1 - 1) * tread if n1 > 1 else tread
            add_steps('梯段一_', n1 - 1, 0.0, 0.0, 1, 0, fw)
            land_top = riser_h * n1
            parts.append(_part('休息平台', (land_d, fw, land_top),
                               (run1 + land_d / 2, 0, land_top / 2)))
            add_steps_y('梯段二_', n2, sgn * fw / 2, run1 + land_d - fw / 2, sgn, n1, fw)
            add_handrail('梯段一_', max(1, n1 - 1), 0.0, rail_y1, 1, 0)
            if with_handrail:
                # 平台外缘水平扶手（与两段斜扶手分段衔接）+ 两端立柱
                parts.append(_part('休息平台_扶手', (60, fw, 80),
                                   (run1 + land_d - 30, 0, land_top + rail_h)))
                for e in (-1, 1):
                    parts.append(_part(f'休息平台_扶手立柱_{1 if e < 0 else 2}', (40, 40, rail_h),
                                       (run1 + land_d - 30, e * (fw / 2 - 30),
                                        land_top + rail_h / 2)))
            add_handrail_y('梯段二_', n2, sgn * fw / 2, run1 + land_d - 30, sgn, n1)
            key.update({'flight1_risers': n1, 'flight2_risers': n2,
                        'landing_top': round(land_top, 2),
                        'direction': 'left' if sgn > 0 else 'right'})
        bbox_val = _bbox_zrot(parts)
        key.update({'overall_w': round(bbox_val[1], 2), 'total_run': round(bbox_val[0], 2)})

    elif kind == 'three':
        total_w = 2 * flight_w + well_gap
        land_d = landing_d if landing_d else flight_w * 2 + well_gap
        n1, n2, n3 = _split_risers(n, [risers1, risers2, risers3])
        y1 = -(well_gap / 2 + flight_w / 2)
        y2 = well_gap / 2 + flight_w / 2
        run1 = (n1 - 1) * tread if n1 > 1 else tread
        add_steps('梯段一_', n1 - 1, 0.0, y1, 1, 0, flight_w)
        lt1 = riser_h * n1
        parts.append(_part('休息平台_1', (land_d, total_w, lt1),
                           (run1 + land_d / 2, 0, lt1 / 2)))
        x2_start = run1 + land_d
        add_steps('梯段二_', n2 - 1, x2_start, y2, -1, n1, flight_w)
        x2_end = x2_start - (n2 - 1) * tread
        lt2 = riser_h * (n1 + n2)
        parts.append(_part('休息平台_2', (land_d, total_w, lt2),
                           (x2_end - land_d / 2, 0, lt2 / 2)))
        x3_start = x2_end - land_d
        add_steps('梯段三_', n3, x3_start, y1, 1, n1 + n2, flight_w)
        add_handrail('梯段一_', max(1, n1 - 1), 0.0, y1 - flight_w / 2 + 30, 1, 0)
        add_handrail('梯段二_', max(1, n2 - 1), x2_start, y2 + flight_w / 2 - 30, -1, n1)
        add_handrail('梯段三_', n3, x3_start, y1 - flight_w / 2 + 30, 1, n1 + n2)
        if with_handrail:
            # 两平台外缘各一段水平扶手 + 两端立柱
            for tag, lx, lt in (('休息平台_1', run1 + land_d - 30, lt1),
                                ('休息平台_2', x2_end - land_d + 30, lt2)):
                parts.append(_part(f'{tag}_扶手', (60, total_w, 80), (lx, 0, lt + rail_h)))
                for e in (-1, 1):
                    parts.append(_part(f'{tag}_扶手立柱_{1 if e < 0 else 2}', (40, 40, rail_h),
                                       (lx, e * (total_w / 2 - 30), lt + rail_h / 2)))
        bbox_val = _bbox(parts)
        key.update({'overall_w': total_w, 'flight1_risers': n1, 'flight2_risers': n2,
                    'flight3_risers': n3, 'landing1_top': round(lt1, 2),
                    'landing2_top': round(lt2, 2), 'total_run': round(bbox_val[0], 2)})

    elif kind == 'spiral':
        ir = inner_r if inner_r is not None else 120.0
        orr = outer_r if outer_r is not None else 1100.0
        sgn = -1 if (direction or 'ccw') == 'cw' else 1
        sa_deg = float(step_angle) if step_angle else (float(total_angle) if total_angle else 360.0) / n
        sa = math.radians(sa_deg)
        r_mid = (ir + orr) / 2
        tang = r_mid * sa + 50
        for i in range(n):
            a = sgn * sa * (i + 0.5)
            top = riser_h * (i + 1)
            parts.append(_part(f'螺旋踏步_{i + 1}', (orr, tang, top),
                               (orr / 2 * math.cos(a), orr / 2 * math.sin(a), top / 2),
                               rot=(0, 0, a)))
        # 中心柱：双向方柱叠合近似圆柱（零件体系只有盒体）
        parts.append(_part('中心柱', (2 * ir, 2 * ir, floor_h), (0, 0, floor_h / 2)))
        parts.append(_part('中心柱_斜', (2 * ir, 2 * ir, floor_h), (0, 0, floor_h / 2),
                           rot=(0, 0, math.pi / 4)))
        add_fan_rail('外圈_', (0.0, 0.0), orr - 30, 0.0, sgn * sa, n, 0)
        bbox_val = _bbox_zrot(parts)
        key.update({'overall_w': 2 * orr, 'total_run': 2 * orr,
                    'inner_r': ir, 'outer_r': orr,
                    'step_angle': round(sa_deg, 2), 'total_angle': round(sa_deg * n, 2),
                    'direction': 'cw' if sgn < 0 else 'ccw'})

    elif kind == 'curved':
        ir = inner_r if inner_r is not None else 2400.0
        orr = ir + width
        sgn = -1 if (direction or 'ccw') == 'cw' else 1
        r_mid = ir + width / 2
        sa_deg = float(step_angle) if step_angle else math.degrees(tread / r_mid)
        sa = math.radians(sa_deg)
        for i in range(n):
            a = sgn * sa * (i + 0.5)
            top = riser_h * (i + 1)
            parts.append(_part(f'弧形踏步_{i + 1}', (width + 40, r_mid * sa + 40, top),
                               (r_mid * math.cos(a), r_mid * math.sin(a), top / 2),
                               rot=(0, 0, a)))
        add_fan_rail('外圈_', (0.0, 0.0), orr - 30, 0.0, sgn * sa, n, 0)
        bbox_val = _bbox_zrot(parts)
        key.update({'overall_w': round(bbox_val[1], 2), 'total_run': round(bbox_val[0], 2),
                    'inner_r': ir, 'outer_r': orr,
                    'step_angle': round(sa_deg, 2), 'total_angle': round(sa_deg * n, 2),
                    'direction': 'cw' if sgn < 0 else 'ccw'})

    elif kind == 'scissor':
        # 同井两部双跑：乙梯为甲梯的 X 向镜像（起点在对端，交错上升），沿 Y 并排 + stair_gap
        sub = stair_layout(floor_h=floor_h, max_riser=max_riser, tread=tread,
                           flight_w=flight_w, well_gap=well_gap, landing_d=landing_d,
                           with_handrail=with_handrail, rail_h=rail_h, kind='double',
                           turn=turn, risers1=risers1, risers2=risers2,
                           winder_count=winder_count)
        sub_kd = sub['key_dims']
        flight1 = sub_kd.get('flight1_risers') or sub_kd.get('a_flight1_risers')
        flight2 = sub_kd.get('flight2_risers') or sub_kd.get('a_flight2_risers')
        sp = sub['parts']
        min_e = min(p['center'][0] - p['size'][0] / 2 for p in sp)
        max_e = max(p['center'][0] + p['size'][0] / 2 for p in sp)
        sub_w = sub['key_dims']['overall_w']
        for tag, mirror, dy in (('甲梯', False, -(sub_w + stair_gap) / 2),
                                ('乙梯', True, (sub_w + stair_gap) / 2)):
            for p in sp:
                q = dict(p)
                q['name'] = f'{tag}_{p["name"]}'
                cx, cy, cz = p['center']
                if mirror:
                    cx = min_e + max_e - cx
                    if 'rot' in q:
                        rx, ry, rz = q['rot']
                        q['rot'] = (rx, -ry, -rz)
                q['center'] = (cx, cy + dy, cz)
                parts.append(q)
        bbox_val = _bbox(parts)
        key.update({'stair_a_risers': n, 'stair_b_risers': n,
                    'a_flight1_risers': flight1,
                    'a_flight2_risers': flight2,
                    'b_flight1_risers': flight1,
                    'b_flight2_risers': flight2,
                    'stair_gap': stair_gap, 'turn': turn,
                    'overall_w': 2 * sub_w + stair_gap,
                    'total_run': round(max_e - min_e, 2)})

    else:
        raise ValueError(f'未知楼梯 kind={kind!r}，可选：straight / double / quarter / '
                         f'three / spiral / curved / scissor')
    return {'parts': parts, 'bbox': bbox_val if bbox_val is not None else _bbox(parts),
            'key_dims': key}


# ---------------------------------------------------------------- 栏杆
def railing_layout(length=3000.0, height=900.0, picket=15.0, clear=105.0,
                   top_rail_w=60.0, top_rail_h=40.0, with_bottom_rail=True):
    """竖杆式栏杆：立杆净距 <= clear（默认 105，对齐 GB 50352 与既有口径），
    顶扶手 + 下横杆。立杆数由「节距 <= picket + clear」反推，实际净距回写 key_dims。"""
    max_pitch = picket + clear
    segments = max(1, math.ceil(length / max_pitch))
    pitch = length / segments
    actual_clear = pitch - picket
    parts = [ _part('顶扶手', (length, top_rail_w, top_rail_h), (0, 0, height - top_rail_h / 2)) ]
    if with_bottom_rail:
        parts.append(_part('下横杆', (length, 20, 40), (0, 0, 120)))
    for i in range(segments + 1):
        x = -length / 2 + i * pitch
        parts.append(_part(f'立杆_{i + 1}', (picket, picket, height - top_rail_h),
                           (x, 0, (height - top_rail_h) / 2)))
    return {'parts': parts, 'bbox': _bbox(parts),
            'key_dims': {'picket_count': segments + 1, 'pitch': round(pitch, 2),
                         'actual_clear': round(actual_clear, 2), 'height': height}}


# ---------------------------------------------------------------- 幕墙单元
def curtain_wall_layout(width=3600.0, height=3300.0, bay=1200.0, row_h=1650.0,
                        mullion_w=60.0, mullion_d=120.0, transom_h=80.0,
                        transom_d=100.0, glass_t=12.0):
    """幕墙单元：竖挺按 bay 分格（实际格宽 = 总宽/格数）、横梁按 row_h 分层，
    玻璃嵌板逐格生成。原点在单元左下角（与其他组件居中原点不同，key_dims 注明）。"""
    bays = max(1, round(width / bay))
    rows = max(1, round(height / row_h))
    actual_bay = width / bays
    actual_row = height / rows
    parts = []
    for i in range(bays + 1):
        x = i * actual_bay
        parts.append(_part(f'竖挺_{i + 1}', (mullion_w, mullion_d, height),
                           (x, 0, height / 2)))
    for j in range(rows + 1):
        z = j * actual_row
        parts.append(_part(f'横梁_{j + 1}', (width, transom_d, transom_h),
                           (width / 2, 0, min(z, height - transom_h / 2) if j == rows else z + transom_h / 2)))
    for i in range(bays):
        for j in range(rows):
            cx = i * actual_bay + actual_bay / 2
            cz = j * actual_row + actual_row / 2
            parts.append(_part(f'玻璃_{i + 1}_{j + 1}',
                               (actual_bay - mullion_w, glass_t, actual_row - transom_h),
                               (cx, 0, cz)))
    return {'parts': parts,
            'bbox': (width, max(mullion_d, transom_d), height),
            'key_dims': {'bays': bays, 'rows': rows,
                         'actual_bay': round(actual_bay, 2), 'actual_row': round(actual_row, 2),
                         'panel_count': bays * rows, 'origin': 'left-bottom'}}
