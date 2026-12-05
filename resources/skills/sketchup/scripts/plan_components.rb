# encoding: utf-8
# SketchUp 参数化组件库（建模真实度第 2 项）：门 / 窗 / 楼梯 / 栏杆 / 幕墙单元。
#
# 用法（eval_ruby，路径用正斜杠）：
#
#   load '<技能目录>/scripts/plan_components.rb'
#   DesignAgentComponents.build('railing', { 'length' => 4200, 'height' => 900 },
#                               name: '栏杆_阳台_01', origin: [0, 0, 0])
#   # 返回 JSON 字符串：{component, name, parts, bbox_mm, key_dims, snapped, params}
#   # snapped = 模数吸附变更清单（原值→吸附值），必须如实转述，不许静默改数；
#   # key_dims 是吸附后的值。参数也可只从尺寸数据文件读（数据源唯一）：
#   DesignAgentComponents.build_from_source('<工作区>/<项目>/dimension_source.json', '主楼梯')
#
# 布局数学与 Blender 线 components_layout.py 同一套口径（同参数名、同默认值、
# 同 key_dims），纯函数 *_layout 不碰 SketchUp API，可在桩件测试里独立验证
# （scripts/test_builder_components.rb）。plan.json 数据流仍走 plan_builder.rb；
# 本库补的是「单独加一个带构造细部的组件」场景（深化、补件、自由建模）。
# 坐标约定（毫米）：X 宽（原点居中）、Y 进深、Z 向上，原点在组件底部中心；
# 幕墙单元原点在左下角（key_dims.origin = 'left-bottom'）。

require 'json'

module DesignAgentComponents
  def self.mm(v)
    v.to_f / 25.4
  end

  def self.pt(x_mm, y_mm, z_mm = 0)
    Geom::Point3d.new(mm(x_mm), mm(y_mm), mm(z_mm))
  end

  def self.part(name, size, center, rot = nil)
    p = { 'name' => name, 'size' => size.map(&:to_f), 'center' => center.map(&:to_f) }
    p['rot'] = rot.map(&:to_f) if rot
    p
  end

  def self.bbox(parts)
    xs = parts.flat_map { |p| [p['center'][0] - p['size'][0] / 2, p['center'][0] + p['size'][0] / 2] }
    ys = parts.flat_map { |p| [p['center'][1] - p['size'][1] / 2, p['center'][1] + p['size'][1] / 2] }
    zs = parts.flat_map { |p| [p['center'][2] - p['size'][2] / 2, p['center'][2] + p['size'][2] / 2] }
    [xs.max - xs.min, ys.max - ys.min, zs.max - zs.min]
  end

  # ---------------------------------------------------------------- 门
  def self.door_layout(o = {})
    opening_w = (o['opening_w'] || 900).to_f
    opening_h = (o['opening_h'] || 2100).to_f
    leaf_t = (o['leaf_t'] || 45).to_f
    double = o['double'] ? true : false
    with_frame = o.key?('with_frame') ? o['with_frame'] : true
    frame_w = (o['frame_w'] || 90).to_f
    frame_d = (o['frame_d'] || 140).to_f
    parts = []
    if with_frame
      jamb_h = opening_h + frame_w
      { '左' => -1, '右' => 1 }.each do |side, sign|
        parts << part("门套立柱_#{side}", [frame_w, frame_d, jamb_h],
                      [sign * (opening_w / 2 + frame_w / 2), 0, jamb_h / 2])
      end
      parts << part('门套顶梁', [opening_w + 2 * frame_w, frame_d, frame_w],
                    [0, 0, opening_h + frame_w / 2])
    end
    leaf_h = opening_h - 6
    if double
      leaf_w = opening_w / 2 - 4
      [-1, 1].each_with_index do |sign, i|
        parts << part("门扇_#{i + 1}", [leaf_w, leaf_t, leaf_h],
                      [sign * (leaf_w / 2 + 1), 0, leaf_h / 2 + 3])
      end
      leaf_count = 2
    else
      parts << part('门扇_1', [opening_w - 6, leaf_t, leaf_h], [0, 0, leaf_h / 2 + 3])
      leaf_count = 1
    end
    { 'parts' => parts, 'bbox' => bbox(parts),
      'key_dims' => { 'overall_w' => opening_w + (with_frame ? 2 * frame_w : 0),
                      'overall_h' => opening_h + (with_frame ? frame_w : 0),
                      'opening_w' => opening_w, 'opening_h' => opening_h,
                      'leaf_count' => leaf_count } }
  end

  # ---------------------------------------------------------------- 窗
  def self.window_layout(o = {})
    width = (o['width'] || 1500).to_f
    height = (o['height'] || 1500).to_f
    sill = (o['sill'] || 900).to_f
    kind = (o['kind'] || 'fixed').to_s
    frame = (o['frame'] || 60).to_f
    frame_d = (o['frame_d'] || 100).to_f
    glass_t = (o['glass_t'] || 12).to_f
    mullion_v = (o['mullion_v'] || 0).to_i
    sill = 0.0 if kind == 'floor'
    parts = []
    parts << part('窗框_下', [width, frame_d, frame], [0, 0, frame / 2])
    parts << part('窗框_上', [width, frame_d, frame], [0, 0, height - frame / 2])
    { '左' => -1, '右' => 1 }.each do |side, sign|
      parts << part("窗框_#{side}", [frame, frame_d, height - 2 * frame],
                    [sign * (width / 2 - frame / 2), 0, height / 2])
    end
    inner_w = width - 2 * frame
    inner_h = height - 2 * frame
    if kind == 'sliding'
      sash_w = inner_w / 2 + frame / 2
      [[-1, -frame_d / 4], [1, frame_d / 4]].each_with_index do |(sign, y_off), i|
        cx = sign * (inner_w / 4)
        parts << part("推拉扇框_#{i + 1}", [sash_w, 24, inner_h], [cx, y_off, height / 2])
        parts << part("推拉扇玻璃_#{i + 1}", [sash_w - 2 * frame, glass_t, inner_h - 2 * frame],
                      [cx, y_off, height / 2])
      end
    else
      (0...mullion_v).each do |i|
        x = -inner_w / 2 + inner_w * (i + 1) / (mullion_v + 1)
        parts << part("竖梃_#{i + 1}", [frame * 0.8, frame_d * 0.8, inner_h], [x, 0, height / 2])
      end
      parts << part('玻璃', [inner_w, glass_t, inner_h], [0, 0, height / 2])
    end
    { 'parts' => parts, 'bbox' => bbox(parts),
      'key_dims' => { 'overall_w' => width, 'overall_h' => height, 'sill' => sill,
                      'glass_w' => inner_w, 'glass_h' => inner_h, 'kind' => kind } }
  end

  # ---------------------------------------------------------------- 楼梯
  # 两点间斜扶手段：盒体长轴对准 A→B（rot = 偏航 yaw + 俯仰 pitch）。
  # 螺旋/弧形/扇形转角的扶手以这种分段斜杆近似整圆弧/整扇面，逐段衔接。
  def self.rail_segment(name, a, b, w = 60.0, h = 80.0)
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    dz = b[2] - a[2]
    length = Math.sqrt(dx * dx + dy * dy + dz * dz)
    yaw = Math.atan2(dy, dx)
    pitch = Math.atan2(dz, Math.hypot(dx, dy))
    part(name, [length, w, h],
         [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
         [0.0, -pitch, yaw])
  end

  # 计入绕 Z 旋转的包围盒（扇形/螺旋/弧形踏步用）：足迹四角按 rot[2] 旋转取极值；
  # 绕 X/Y 的旋转忽略（与 bbox 对扶手斜段的口径一致，属近似）。
  def self.bbox_zrot(parts)
    xs = []
    ys = []
    zs = []
    parts.each do |p|
      cx, cy, cz = p['center']
      sx, sy, sz = p['size']
      rz = p['rot'] ? p['rot'][2].to_f : 0.0
      if rz != 0.0
        c = Math.cos(rz)
        s = Math.sin(rz)
        [-sx / 2, sx / 2].each do |dx|
          [-sy / 2, sy / 2].each do |dy|
            xs << cx + dx * c - dy * s
            ys << cy + dx * s + dy * c
          end
        end
      else
        xs += [cx - sx / 2, cx + sx / 2]
        ys += [cy - sy / 2, cy + sy / 2]
      end
      zs += [cz - sz / 2, cz + sz / 2]
    end
    [xs.max - xs.min, ys.max - ys.min, zs.max - zs.min]
  end

  # 总级数 n 按 specs 分配到各梯段：给了的照给，没给的均分（靠前梯段先取整、多分一级）。
  def self.split_risers(n, specs)
    specs = specs.dup
    fixed = specs.compact.sum
    open_idx = specs.each_index.select { |i| specs[i].nil? }
    if open_idx.empty?
      raise ArgumentError, "梯段级数之和 #{fixed} != 总级数 #{n}" if fixed != n
      return specs
    end
    remaining = n - fixed
    open_idx.each_with_index do |idx, j|
      slots = open_idx.length - j
      v = (remaining.to_f / slots).ceil
      specs[idx] = v
      remaining -= v
    end
    if specs.any? { |s| s < 1 }
      raise ArgumentError, "梯段级数分配不合法：#{specs.inspect}（总级数 #{n}）"
    end
    specs
  end

  # 从原点沿角度 a 的射线到矩形 [0, x_max]×[y_min, y_max] 边界的距离（原点在左边界上）。
  # 扇形踏步按所在角度取转角区的实际可达长度，避免等长箱体戳出梯井。
  def self.ray_rect(a, x_max, y_min, y_max)
    ts = []
    ca = Math.cos(a)
    sa = Math.sin(a)
    ts << x_max / ca if ca > 1e-9
    ts << y_max / sa if sa > 1e-9
    ts << y_min / sa if sa < -1e-9
    ts.empty? ? 0.0 : ts.min
  end

  # kind: straight 直跑 / double 双跑 / quarter L 形转角 / three 三跑 /
  #       spiral 螺旋 / curved 弧形 / scissor 剪刀（同井两部双跑交错）。
  # turn: landing 平台转角（默认）/ winder 扇形踏步转角（仅 double、quarter）。
  # direction: quarter 用 left（默认）/ right；spiral、curved 用 ccw（默认）/ cw。
  # risers1/2/3: 各梯段级数，缺省自动分配；扇形转角时 winder_count 为扇形级数
  # （risers1、risers2 都给了则扇形级数 = 总级数 - 两段之和）。
  # spiral: inner_r 中心柱半径（默认 120）/ outer_r 外径（默认 1100）；
  # curved: inner_r 内弧半径（默认 2400），外径 = inner_r + width。
  # step_angle: 每级转角（度）；缺省由 total_angle（默认 360）/ 级数反推，
  # curved 缺省按 tread / 中半径反推。scissor: stair_gap 两梯间隔（默认 200）。
  # 踏步一律叠箱（无踏板+梯梁结构做法，LI 已确认不需要）；扇形踏步以旋转箱体
  # 近似楔形，螺旋/弧形/扇形扶手以分段斜杆近似，中心柱以双向方柱近似圆柱。
  def self.stair_layout(o = {})
    floor_h = (o['floor_h'] || 3000).to_f
    max_riser = (o['max_riser'] || 175).to_f
    tread = (o['tread'] || 260).to_f
    width = (o['width'] || 1050).to_f
    kind = (o['kind'] || 'straight').to_s
    flight_w = (o['flight_w'] || 550).to_f
    well_gap = (o['well_gap'] || 100).to_f
    landing_d = o['landing_d'] ? o['landing_d'].to_f : nil
    with_handrail = o.key?('with_handrail') ? o['with_handrail'] : true
    rail_h = (o['rail_h'] || 900).to_f
    turn = (o['turn'] || 'landing').to_s
    direction = o['direction'] ? o['direction'].to_s : nil
    risers1 = o['risers1'] ? o['risers1'].to_i : nil
    risers2 = o['risers2'] ? o['risers2'].to_i : nil
    risers3 = o['risers3'] ? o['risers3'].to_i : nil
    winder_count = (o['winder_count'] || 3).to_i
    inner_r = o['inner_r'] ? o['inner_r'].to_f : nil
    outer_r = o['outer_r'] ? o['outer_r'].to_f : nil
    step_angle = o['step_angle'] ? o['step_angle'].to_f : nil
    total_angle = o['total_angle'] ? o['total_angle'].to_f : nil
    stair_gap = (o['stair_gap'] || 200).to_f
    n = [2, (floor_h / max_riser).ceil].max
    riser_h = floor_h / n
    parts = []
    key = { 'risers' => n, 'riser_h' => riser_h.round(2), 'tread' => tread }
    bbox_val = nil

    add_steps = lambda do |prefix, count, x0, y_center, dir_x, z_base, step_w|
      (0...count).each do |i|
        top = riser_h * (z_base + i + 1)
        cx = x0 + dir_x * (i * tread + tread / 2)
        parts << part("#{prefix}踏步_#{i + 1}", [tread, step_w, top], [cx, y_center, top / 2])
      end
    end
    add_steps_y = lambda do |prefix, count, y0, x_center, dir_y, z_base, step_w|
      (0...count).each do |i|
        top = riser_h * (z_base + i + 1)
        cy = y0 + dir_y * (i * tread + tread / 2)
        parts << part("#{prefix}踏步_#{i + 1}", [step_w, tread, top], [x_center, cy, top / 2])
      end
    end
    add_handrail = lambda do |prefix, count, x0, y_center, dir_x, z_base|
      next unless with_handrail
      run = count * tread
      rise = riser_h * count
      length = Math.hypot(run, rise)
      angle = Math.atan2(rise, run)
      cx = x0 + dir_x * run / 2
      cz = riser_h * z_base + rise / 2 + rail_h
      parts << part("#{prefix}扶手", [length, 60, 80], [cx, y_center, cz], [0, -dir_x * angle, 0])
      posts = [2, (run / 900).floor + 1].max
      (0...posts).each do |i|
        frac = posts > 1 ? i.to_f / (posts - 1) : 0.0
        px = x0 + dir_x * run * frac
        pz = riser_h * z_base + riser_h * count * frac
        parts << part("#{prefix}扶手立柱_#{i + 1}", [40, 40, rail_h], [px, y_center, pz + rail_h / 2])
      end
    end
    add_handrail_y = lambda do |prefix, count, y0, x_center, dir_y, z_base|
      next unless with_handrail
      run = count * tread
      rise = riser_h * count
      length = Math.hypot(run, rise)
      angle = Math.atan2(rise, run)
      cy = y0 + dir_y * run / 2
      cz = riser_h * z_base + rise / 2 + rail_h
      parts << part("#{prefix}扶手", [60, length, 80], [x_center, cy, cz], [dir_y * angle, 0, 0])
      posts = [2, (run / 900).floor + 1].max
      (0...posts).each do |i|
        frac = posts > 1 ? i.to_f / (posts - 1) : 0.0
        py = y0 + dir_y * run * frac
        pz = riser_h * z_base + riser_h * count * frac
        parts << part("#{prefix}扶手立柱_#{i + 1}", [40, 40, rail_h], [x_center, py, pz + rail_h / 2])
      end
    end
    # 扇形/弧线外缘扶手：各级边界采样（count+1 点），段间斜杆衔接 + 逐点立柱
    add_fan_rail = lambda do |prefix, pivot, radius, ang0, ang_step, count, z_base|
      next unless with_handrail
      px, py = pivot
      pts = (0..count).map do |k|
        a = ang0 + ang_step * k
        [px + radius * Math.cos(a), py + radius * Math.sin(a), riser_h * (z_base + k) + rail_h]
      end
      (0...count).each do |k|
        parts << DesignAgentComponents.rail_segment("#{prefix}扶手_#{k + 1}", pts[k], pts[k + 1])
      end
      pts.each_with_index do |(x, y, z), k|
        parts << part("#{prefix}扶手立柱_#{k + 1}", [40, 40, rail_h], [x, y, z - rail_h / 2])
      end
    end
    # 扇形踏步：每级一个绕 Z 旋转的箱体，径向长度按 reach(角度) 取转角区实际边界
    add_winders = lambda do |prefix, pivot, ang0, ang_step, count, z_base, reach, tang_w|
      px, py = pivot
      (0...count).each do |i|
        a = ang0 + ang_step * (i + 0.5)
        top = riser_h * (z_base + i + 1)
        radial_len = reach.call(a) * 0.98
        d = radial_len / 2 - radial_len * 0.10
        parts << part("#{prefix}扇形踏步_#{i + 1}", [radial_len, tang_w, top],
                      [px + d * Math.cos(a), py + d * Math.sin(a), top / 2], [0, 0, a])
      end
    end
    # 返回 [n1, w, n2]：risers1/risers2 都给了则 w = n - n1 - n2，否则 w = winder_count
    resolve_winder = lambda do
      if !risers1.nil? && !risers2.nil?
        w = n - risers1 - risers2
        raise ArgumentError, "扇形级数 = 总级数 #{n} - 两段 #{risers1}+#{risers2} < 1" if w < 1
        [risers1, w, risers2]
      else
        w = winder_count
        n1, n2 = DesignAgentComponents.split_risers(n - w, [risers1, risers2])
        [n1, w, n2]
      end
    end

    if kind == 'straight'
      add_steps.call('', n - 1, 0.0, 0.0, 1, 0, width)
      add_handrail.call('', n - 1, 0.0, -width / 2 + 30, 1, 0)
      key.merge!('overall_w' => width, 'total_run' => ((n - 1) * tread).round(2))
    elsif kind == 'double'
      total_w = 2 * flight_w + well_gap
      land_d = landing_d || (flight_w * 2 + well_gap)
      y1 = -(well_gap / 2 + flight_w / 2)
      y2 = well_gap / 2 + flight_w / 2
      if turn == 'winder'
        n1, w, n2 = resolve_winder.call
        run1 = n1 * tread
        add_steps.call('梯段一_', n1, 0.0, y1, 1, 0, flight_w)
        pivot = [run1, 0.0]
        r_walk = well_gap / 2 + flight_w / 2
        ang_step = Math::PI / w
        add_winders.call('转角_', pivot, -Math::PI / 2, ang_step, w, n1,
                         ->(a) { DesignAgentComponents.ray_rect(a, land_d, -total_w / 2, total_w / 2) },
                         r_walk * ang_step + 80)
        add_steps.call('梯段二_', n2, run1 + land_d, y2, -1, n1 + w, flight_w)
        add_handrail.call('梯段一_', n1, 0.0, y1 - flight_w / 2 + 30, 1, 0)
        add_fan_rail.call('转角_', pivot, r_walk + flight_w / 2 - 30, -Math::PI / 2, ang_step, w, n1)
        add_handrail.call('梯段二_', n2, run1 + land_d, y2 + flight_w / 2 - 30, -1, n1 + w)
        key.merge!('overall_w' => total_w, 'flight1_risers' => n1, 'flight2_risers' => n2,
                   'winder_risers' => w, 'turn' => 'winder',
                   'total_run' => (run1 + land_d).round(2))
      else
        n1, n2 = DesignAgentComponents.split_risers(n, [risers1, risers2])
        run1 = n1 > 1 ? (n1 - 1) * tread : tread
        add_steps.call('梯段一_', n1 - 1, 0.0, y1, 1, 0, flight_w)
        land_top = riser_h * n1
        land_x = run1 + land_d / 2
        parts << part('休息平台', [land_d, total_w, land_top], [land_x, 0, land_top / 2])
        add_steps.call('梯段二_', n2, land_x + land_d / 2, y2, -1, n1, flight_w)
        add_handrail.call('梯段一_', [1, n1 - 1].max, 0.0, y1 - flight_w / 2 + 30, 1, 0)
        add_handrail.call('梯段二_', n2, land_x + land_d / 2, y2 + flight_w / 2 - 30, -1, n1)
        key.merge!('overall_w' => total_w, 'flight1_risers' => n1, 'flight2_risers' => n2,
                   'landing_top' => land_top.round(2), 'total_run' => (land_x + land_d / 2).round(2))
      end
    elsif kind == 'quarter'
      fw = flight_w
      sgn = (direction || 'left') == 'left' ? 1 : -1
      rail_y1 = -sgn * (fw / 2 - 30) # 第一段扶手在转角外侧
      if turn == 'winder'
        n1, w, n2 = resolve_winder.call
        run1 = n1 * tread
        add_steps.call('梯段一_', n1, 0.0, 0.0, 1, 0, fw)
        pivot = [run1, sgn * fw / 2] # L 形凹角（转角圆心）
        ang0 = -sgn * Math::PI / 2
        ang_step = sgn * (Math::PI / 2) / w
        y_lo, y_hi = sgn > 0 ? [-fw, 0.0] : [0.0, fw]
        add_winders.call('转角_', pivot, ang0, ang_step, w, n1,
                         ->(a) { DesignAgentComponents.ray_rect(a, fw, y_lo, y_hi) },
                         (fw / 2) * ang_step.abs + 80)
        add_steps_y.call('梯段二_', n2, sgn * fw / 2, run1 + fw / 2, sgn, n1 + w, fw)
        add_handrail.call('梯段一_', n1, 0.0, rail_y1, 1, 0)
        add_fan_rail.call('转角_', pivot, fw - 30, ang0, ang_step, w, n1)
        add_handrail_y.call('梯段二_', n2, sgn * fw / 2, run1 + fw - 30, sgn, n1 + w)
        key.merge!('flight1_risers' => n1, 'flight2_risers' => n2, 'winder_risers' => w,
                   'turn' => 'winder', 'direction' => sgn > 0 ? 'left' : 'right')
      else
        n1, n2 = DesignAgentComponents.split_risers(n, [risers1, risers2])
        land_d = landing_d || fw
        run1 = n1 > 1 ? (n1 - 1) * tread : tread
        add_steps.call('梯段一_', n1 - 1, 0.0, 0.0, 1, 0, fw)
        land_top = riser_h * n1
        parts << part('休息平台', [land_d, fw, land_top], [run1 + land_d / 2, 0, land_top / 2])
        add_steps_y.call('梯段二_', n2, sgn * fw / 2, run1 + land_d - fw / 2, sgn, n1, fw)
        add_handrail.call('梯段一_', [1, n1 - 1].max, 0.0, rail_y1, 1, 0)
        if with_handrail
          # 平台外缘水平扶手（与两段斜扶手分段衔接）+ 两端立柱
          parts << part('休息平台_扶手', [60, fw, 80], [run1 + land_d - 30, 0, land_top + rail_h])
          [-1, 1].each do |e|
            parts << part("休息平台_扶手立柱_#{e < 0 ? 1 : 2}", [40, 40, rail_h],
                          [run1 + land_d - 30, e * (fw / 2 - 30), land_top + rail_h / 2])
          end
        end
        add_handrail_y.call('梯段二_', n2, sgn * fw / 2, run1 + land_d - 30, sgn, n1)
        key.merge!('flight1_risers' => n1, 'flight2_risers' => n2,
                   'landing_top' => land_top.round(2),
                   'direction' => sgn > 0 ? 'left' : 'right')
      end
      bbox_val = bbox_zrot(parts)
      key.merge!('overall_w' => bbox_val[1].round(2), 'total_run' => bbox_val[0].round(2))
    elsif kind == 'three'
      total_w = 2 * flight_w + well_gap
      land_d = landing_d || (flight_w * 2 + well_gap)
      n1, n2, n3 = DesignAgentComponents.split_risers(n, [risers1, risers2, risers3])
      y1 = -(well_gap / 2 + flight_w / 2)
      y2 = well_gap / 2 + flight_w / 2
      run1 = n1 > 1 ? (n1 - 1) * tread : tread
      add_steps.call('梯段一_', n1 - 1, 0.0, y1, 1, 0, flight_w)
      lt1 = riser_h * n1
      parts << part('休息平台_1', [land_d, total_w, lt1], [run1 + land_d / 2, 0, lt1 / 2])
      x2_start = run1 + land_d
      add_steps.call('梯段二_', n2 - 1, x2_start, y2, -1, n1, flight_w)
      x2_end = x2_start - (n2 - 1) * tread
      lt2 = riser_h * (n1 + n2)
      parts << part('休息平台_2', [land_d, total_w, lt2], [x2_end - land_d / 2, 0, lt2 / 2])
      x3_start = x2_end - land_d
      add_steps.call('梯段三_', n3, x3_start, y1, 1, n1 + n2, flight_w)
      add_handrail.call('梯段一_', [1, n1 - 1].max, 0.0, y1 - flight_w / 2 + 30, 1, 0)
      add_handrail.call('梯段二_', [1, n2 - 1].max, x2_start, y2 + flight_w / 2 - 30, -1, n1)
      add_handrail.call('梯段三_', n3, x3_start, y1 - flight_w / 2 + 30, 1, n1 + n2)
      if with_handrail
        # 两平台外缘各一段水平扶手 + 两端立柱
        [['休息平台_1', run1 + land_d - 30, lt1],
         ['休息平台_2', x2_end - land_d + 30, lt2]].each do |tag, lx, lt|
          parts << part("#{tag}_扶手", [60, total_w, 80], [lx, 0, lt + rail_h])
          [-1, 1].each do |e|
            parts << part("#{tag}_扶手立柱_#{e < 0 ? 1 : 2}", [40, 40, rail_h],
                          [lx, e * (total_w / 2 - 30), lt + rail_h / 2])
          end
        end
      end
      bbox_val = bbox(parts)
      key.merge!('overall_w' => total_w, 'flight1_risers' => n1, 'flight2_risers' => n2,
                 'flight3_risers' => n3, 'landing1_top' => lt1.round(2),
                 'landing2_top' => lt2.round(2), 'total_run' => bbox_val[0].round(2))
    elsif kind == 'spiral'
      ir = inner_r || 120.0
      orr = outer_r || 1100.0
      sgn = (direction || 'ccw') == 'cw' ? -1 : 1
      sa_deg = step_angle || ((total_angle || 360.0) / n)
      sa = sa_deg * Math::PI / 180
      r_mid = (ir + orr) / 2
      tang = r_mid * sa + 50
      (0...n).each do |i|
        a = sgn * sa * (i + 0.5)
        top = riser_h * (i + 1)
        parts << part("螺旋踏步_#{i + 1}", [orr, tang, top],
                      [orr / 2 * Math.cos(a), orr / 2 * Math.sin(a), top / 2], [0, 0, a])
      end
      # 中心柱：双向方柱叠合近似圆柱（零件体系只有盒体）
      parts << part('中心柱', [2 * ir, 2 * ir, floor_h], [0, 0, floor_h / 2])
      parts << part('中心柱_斜', [2 * ir, 2 * ir, floor_h], [0, 0, floor_h / 2], [0, 0, Math::PI / 4])
      add_fan_rail.call('外圈_', [0.0, 0.0], orr - 30, 0.0, sgn * sa, n, 0)
      bbox_val = bbox_zrot(parts)
      key.merge!('overall_w' => 2 * orr, 'total_run' => 2 * orr,
                 'inner_r' => ir, 'outer_r' => orr,
                 'step_angle' => sa_deg.round(2), 'total_angle' => (sa_deg * n).round(2),
                 'direction' => sgn < 0 ? 'cw' : 'ccw')
    elsif kind == 'curved'
      ir = inner_r || 2400.0
      orr = ir + width
      sgn = (direction || 'ccw') == 'cw' ? -1 : 1
      r_mid = ir + width / 2
      sa_deg = step_angle || ((tread / r_mid) * 180 / Math::PI)
      sa = sa_deg * Math::PI / 180
      (0...n).each do |i|
        a = sgn * sa * (i + 0.5)
        top = riser_h * (i + 1)
        parts << part("弧形踏步_#{i + 1}", [width + 40, r_mid * sa + 40, top],
                      [r_mid * Math.cos(a), r_mid * Math.sin(a), top / 2], [0, 0, a])
      end
      add_fan_rail.call('外圈_', [0.0, 0.0], orr - 30, 0.0, sgn * sa, n, 0)
      bbox_val = bbox_zrot(parts)
      key.merge!('overall_w' => bbox_val[1].round(2), 'total_run' => bbox_val[0].round(2),
                 'inner_r' => ir, 'outer_r' => orr,
                 'step_angle' => sa_deg.round(2), 'total_angle' => (sa_deg * n).round(2),
                 'direction' => sgn < 0 ? 'cw' : 'ccw')
    elsif kind == 'scissor'
      # 同井两部双跑：乙梯为甲梯的 X 向镜像（起点在对端，交错上升），沿 Y 并排 + stair_gap
      sub = stair_layout(o.merge('kind' => 'double'))
      sp = sub['parts']
      min_e = sp.map { |p| p['center'][0] - p['size'][0] / 2 }.min
      max_e = sp.map { |p| p['center'][0] + p['size'][0] / 2 }.max
      sub_w = sub['key_dims']['overall_w']
      [['甲梯', false, -(sub_w + stair_gap) / 2],
       ['乙梯', true, (sub_w + stair_gap) / 2]].each do |tag, mirror, dy|
        sp.each do |p|
          q = p.dup
          q['name'] = "#{tag}_#{p['name']}"
          cx, cy, cz = p['center']
          if mirror
            cx = min_e + max_e - cx
            if q['rot']
              rx, ry, rz = q['rot']
              q['rot'] = [rx, -ry, -rz]
            end
          end
          q['center'] = [cx, cy + dy, cz]
          parts << q
        end
      end
      bbox_val = bbox(parts)
      key.merge!('stair_a_risers' => n, 'stair_b_risers' => n,
                 'a_flight1_risers' => sub['key_dims']['flight1_risers'],
                 'a_flight2_risers' => sub['key_dims']['flight2_risers'],
                 'b_flight1_risers' => sub['key_dims']['flight1_risers'],
                 'b_flight2_risers' => sub['key_dims']['flight2_risers'],
                 'stair_gap' => stair_gap, 'turn' => turn,
                 'overall_w' => 2 * sub_w + stair_gap,
                 'total_run' => (max_e - min_e).round(2))
    else
      raise ArgumentError, "未知楼梯 kind=#{kind}，可选：straight / double / quarter / " \
                           'three / spiral / curved / scissor'
    end
    { 'parts' => parts, 'bbox' => bbox_val || bbox(parts), 'key_dims' => key }
  end

  # ---------------------------------------------------------------- 栏杆
  def self.railing_layout(o = {})
    length = (o['length'] || 3000).to_f
    height = (o['height'] || 900).to_f
    picket = (o['picket'] || 15).to_f
    clear = (o['clear'] || 105).to_f
    top_rail_w = (o['top_rail_w'] || 60).to_f
    top_rail_h = (o['top_rail_h'] || 40).to_f
    with_bottom = o.key?('with_bottom_rail') ? o['with_bottom_rail'] : true
    max_pitch = picket + clear
    segments = [1, (length / max_pitch).ceil].max
    pitch = length / segments
    parts = [part('顶扶手', [length, top_rail_w, top_rail_h], [0, 0, height - top_rail_h / 2])]
    parts << part('下横杆', [length, 20, 40], [0, 0, 120]) if with_bottom
    (0..segments).each do |i|
      x = -length / 2 + i * pitch
      parts << part("立杆_#{i + 1}", [picket, picket, height - top_rail_h],
                    [x, 0, (height - top_rail_h) / 2])
    end
    { 'parts' => parts, 'bbox' => bbox(parts),
      'key_dims' => { 'picket_count' => segments + 1, 'pitch' => pitch.round(2),
                      'actual_clear' => (pitch - picket).round(2), 'height' => height } }
  end

  # ---------------------------------------------------------------- 幕墙单元
  def self.curtain_wall_layout(o = {})
    width = (o['width'] || 3600).to_f
    height = (o['height'] || 3300).to_f
    bay = (o['bay'] || 1200).to_f
    row_h = (o['row_h'] || 1650).to_f
    mullion_w = (o['mullion_w'] || 60).to_f
    mullion_d = (o['mullion_d'] || 120).to_f
    transom_h = (o['transom_h'] || 80).to_f
    transom_d = (o['transom_d'] || 100).to_f
    glass_t = (o['glass_t'] || 12).to_f
    bays = [1, (width / bay).round].max
    rows = [1, (height / row_h).round].max
    actual_bay = width / bays
    actual_row = height / rows
    parts = []
    (0..bays).each do |i|
      parts << part("竖挺_#{i + 1}", [mullion_w, mullion_d, height],
                    [i * actual_bay, 0, height / 2])
    end
    (0..rows).each do |j|
      z = j * actual_row
      cz = j == rows ? height - transom_h / 2 : z + transom_h / 2
      parts << part("横梁_#{j + 1}", [width, transom_d, transom_h], [width / 2, 0, cz])
    end
    (0...bays).each do |i|
      (0...rows).each do |j|
        parts << part("玻璃_#{i + 1}_#{j + 1}",
                      [actual_bay - mullion_w, glass_t, actual_row - transom_h],
                      [i * actual_bay + actual_bay / 2, 0, j * actual_row + actual_row / 2])
      end
    end
    { 'parts' => parts, 'bbox' => [width, [mullion_d, transom_d].max, height],
      'key_dims' => { 'bays' => bays, 'rows' => rows,
                      'actual_bay' => actual_bay.round(2), 'actual_row' => actual_row.round(2),
                      'panel_count' => bays * rows, 'origin' => 'left-bottom' } }
  end

  LAYOUTS = {
    'door' => :door_layout, 'window' => :window_layout, 'stair' => :stair_layout,
    'railing' => :railing_layout, 'curtain_wall' => :curtain_wall_layout
  }.freeze

  def self.layout(kind, params = {})
    fn = LAYOUTS[kind.to_s]
    raise "未知组件 #{kind}，可选：#{LAYOUTS.keys.join(', ')}" if fn.nil?
    send(fn, params || {})
  end

  # ---------------------------------------------------------------- 模数吸附
  # 精度三缺口第 2 项，与 Blender 线 components_layout.py 同一套口径：
  # 构建入口对现给的 PARAMS 先吸附再生成零件，变更逐项进返回的 snapped。
  # 只吸附总体尺寸类参数；构造标准值（tread/frame/picket/clear）、上限值
  # （max_riser）与由级数反推的角度（step_angle/total_angle）不吸附；
  # 组件库自身的默认值不在 PARAMS 里，不受影响。
  SNAP_DEFAULT_MODULUS = { 'length' => 100.0, 'height' => 100.0, 'bay' => 300.0, 'angle' => 45.0 }.freeze
  SNAP_RULES = {
    'door' => { 'opening_w' => ['length', nil], 'opening_h' => ['height', nil] },
    'window' => { 'width' => ['length', nil], 'height' => ['height', nil], 'sill' => ['height', nil] },
    'stair' => { 'floor_h' => ['height', nil], 'width' => ['length', nil], 'flight_w' => ['length', nil] },
    'railing' => { 'length' => ['bay', nil] },
    'curtain_wall' => { 'width' => ['bay', nil], 'height' => ['height', nil],
                        'bay' => ['bay', nil], 'row_h' => ['height', nil] }
  }.freeze

  def self.snap_half_up(value, modulus)
    return value.to_f if modulus.nil? || modulus <= 0
    ((value.to_f / modulus + 0.5).floor * modulus).round(3)
  end

  def self.snap_length(value, modulus = 100.0, enabled = true)
    enabled ? snap_half_up(value, modulus) : value.to_f
  end

  def self.snap_height(value, modulus = 100.0, enabled = true)
    enabled ? snap_half_up(value, modulus) : value.to_f
  end

  def self.snap_angle(deg, modulus = 45.0, enabled = true)
    return deg.to_f unless enabled
    snap_half_up(deg, modulus) % 360.0
  end

  def self.snap_point(point, modulus = 100.0, enabled = true)
    return point.map(&:to_f) unless enabled
    point.map { |v| snap_half_up(v, modulus) }
  end

  # 按 SNAP_RULES 吸附一组参数，返回 [新参数, 变更清单]。
  # config 键：'enabled'（false 整体关）/ 'length' / 'height' / 'bay' / 'angle'（各档模数）。
  def self.snap_params(kind, params, config = nil)
    out = (params || {}).dup
    changes = []
    cfg = config || {}
    return [out, changes] if cfg['enabled'] == false || cfg[:enabled] == false
    rules = SNAP_RULES[kind.to_s] || {}
    rules.each do |name, (skind, rule_modulus)|
      raw = (params || {})[name]
      next unless raw.is_a?(Numeric)
      modulus = rule_modulus || cfg[skind] || cfg[skind.to_sym] || SNAP_DEFAULT_MODULUS[skind]
      snapped = skind == 'angle' ? snap_angle(raw, modulus) : snap_half_up(raw, modulus)
      next if (snapped - raw.to_f).abs <= 1e-9
      out[name] = snapped
      changes << { 'param' => name, 'kind' => skind, 'from' => raw.to_f,
                   'to' => snapped, 'modulus' => modulus.to_f }
    end
    [out, changes]
  end

  # ---------------------------------------------------------------- 构建
  # 把零件表落成模型里的一个组（组名 = name），返回报告 Hash。
  # 现给参数先过模数吸附（params['snap'] 可给 false 关闭、或 Hash 配各档
  # 模数），变更清单进返回的 snapped；snap: false 时整体跳过吸附
  # （build_from_source 走这条：数据文件值是唯一数据源，原样使用）。
  def self.build(kind, params = {}, name: nil, origin: [0, 0, 0], snap: true)
    model = Sketchup.active_model
    raise '没有活动模型' if model.nil?
    params = (params || {}).dup
    raw_cfg = params.delete('snap')
    raw_cfg = params.delete(:snap) if raw_cfg.nil?
    cfg = raw_cfg.is_a?(Hash) ? raw_cfg : nil
    enabled = !(raw_cfg == false || (cfg && (cfg['enabled'] == false || cfg[:enabled] == false)))
    changes = []
    if snap && enabled
      params, changes = snap_params(kind, params, cfg)
      length_modulus = (cfg && (cfg['length'] || cfg[:length])) || SNAP_DEFAULT_MODULUS['length']
      snapped_origin = snap_point(origin, length_modulus)
      if snapped_origin != origin.map(&:to_f)
        changes << { 'param' => 'origin', 'kind' => 'point', 'from' => origin.map(&:to_f),
                     'to' => snapped_origin, 'modulus' => length_modulus.to_f }
        origin = snapped_origin
      end
    end
    lay = layout(kind, params)
    root = model.entities.add_group
    root.name = name || kind.to_s
    root.layer = model.layers.add('DA_组件')
    x_shift = lay['key_dims']['origin'] == 'left-bottom' ? lay['bbox'][0] / 2 : 0.0
    lay['parts'].each do |p|
      cx = p['center'][0] - x_shift + origin[0].to_f
      cy = p['center'][1] + origin[1].to_f
      cz = p['center'][2] + origin[2].to_f
      add_box(root.entities, p, [cx, cy, cz])
    end
    { 'component' => kind.to_s, 'name' => root.name, 'parts' => lay['parts'].length,
      'bbox_mm' => lay['bbox'].map { |v| v.round(1) }, 'key_dims' => lay['key_dims'],
      'snapped' => changes, 'params' => params }
  end

  # 从尺寸数据文件按条目名构建（数据源唯一）：参数只从文件读、原样使用不吸附
  # ——断言期望同出此文件，吸附会让断言永远不过。
  def self.build_from_source(path, entry_name, origin: nil)
    load File.expand_path('dimension_source.rb', __dir__) unless defined?(DesignAgentDimensionSource)
    data = DesignAgentDimensionSource.load_source(path)
    entry = DesignAgentDimensionSource.component_params(data, entry_name)
    raise 'build_from_source 不接受额外 origin：请写进 dimension_source.json' unless origin.nil?
    build(entry['component'], entry['params'], name: entry_name,
          origin: entry['origin'] || [0, 0, 0], snap: false)
  end

  def self.build_json(kind, params = {}, name: nil, origin: [0, 0, 0])
    JSON.generate(build(kind, params, name: name, origin: origin))
  end

  # 中心制零件 → 组内盒体（底面 + pushpull），带 rot 的绕自身中心依次转 Z/Y/X
  # （扶手斜段绕 Y、沿 Y 梯段扶手绕 X、扇形/螺旋/弧形踏步绕 Z）。
  def self.add_box(ents, part_hash, center_mm)
    sx, sy, sz = part_hash['size']
    cx, cy, cz = center_mm
    grp = ents.add_group
    grp.name = part_hash['name']
    ge = grp.entities
    x0 = cx - sx / 2
    y0 = cy - sy / 2
    z0 = cz - sz / 2
    face = ge.add_face([pt(x0, y0, z0), pt(x0 + sx, y0, z0), pt(x0 + sx, y0 + sy, z0), pt(x0, y0 + sy, z0)])
    if face
      face.reverse! if face.normal.z < 0
      face.pushpull(mm(sz))
    end
    rot = part_hash['rot']
    if rot
      center = pt(cx, cy, cz)
      rz = rot[2].to_f
      ry = rot[1].to_f
      rx = rot[0].to_f
      # 先绕 Z 偏航（扇形/螺旋/弧形踏步、中心柱斜置盒），再绕偏航后的 Y 轴俯仰
      # （斜扶手/扇面扶手段，与 Blender 欧拉 (0,-pitch,yaw) 合成口径一致），最后绕 X。
      if rz != 0.0
        grp.transform!(Geom::Transformation.rotation(center, Geom::Vector3d.new(0, 0, 1), rz))
      end
      if ry != 0.0
        axis_y = Geom::Vector3d.new(-Math.sin(rz), Math.cos(rz), 0)
        grp.transform!(Geom::Transformation.rotation(center, axis_y, ry))
      end
      if rx != 0.0
        grp.transform!(Geom::Transformation.rotation(center, Geom::Vector3d.new(1, 0, 0), rx))
      end
    end
    grp
  end
end
