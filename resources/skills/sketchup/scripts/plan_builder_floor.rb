# encoding: utf-8
# 一层楼的主体：墙（按门窗洞口拆段）、门窗构件、地面与顶棚。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  def self.build_divided_window_panel(ents, origin, d, n, u0, u1, z0, z1, v_center, mats, opts_h = {})
    w = u1 - u0
    h = z1 - z0
    return if w < 60 || h < 60
    f = [50.0, w * 0.15, h * 0.15].min
    fd = (opts_h[:frame_depth] || 76.0).to_f
    va = v_center - fd / 2.0
    vb = v_center + fd / 2.0
    wall_box_offset(ents, origin, d, n, u0, u0 + f, z0, z1, va, vb, mats[:frame], '窗框')
    wall_box_offset(ents, origin, d, n, u1 - f, u1, z0, z1, va, vb, mats[:frame], '窗框')
    wall_box_offset(ents, origin, d, n, u0 + f, u1 - f, z0, z0 + f, va, vb, mats[:frame], '窗框')
    wall_box_offset(ents, origin, d, n, u0 + f, u1 - f, z1 - f, z1, va, vb, mats[:frame], '窗框')

    inner_u0 = u0 + f
    inner_u1 = u1 - f
    inner_z0 = z0 + f
    inner_z1 = z1 - f
    return if inner_u1 - inner_u0 < 20 || inner_z1 - inner_z0 < 20

    # 上亮横档（窗高 ≥ 1750 或显式 transom 时在距顶 450mm 处设横档）
    has_transom = opts_h.key?(:transom) ? opts_h[:transom] : (h >= 1750.0)
    transom_z = nil
    if has_transom && inner_z1 - inner_z0 > 700.0
      tz = inner_z1 - [450.0, (inner_z1 - inner_z0) * 0.3].min
      mt = 42.0
      wall_box_offset(ents, origin, d, n, inner_u0, inner_u1, tz - mt / 2.0, tz + mt / 2.0, va + 4.0, vb - 4.0, mats[:frame], '横档')
      transom_z = [tz - mt / 2.0, tz + mt / 2.0]
    end

    # 竖向分格（中梃）
    bays = opts_h[:bays] ? opts_h[:bays].to_i : (w < 1100 ? 1 : (w <= 2100 ? 2 : (w <= 3200 ? 3 : [(w / 950.0).round, 3].max)))
    bays = [[bays, 1].max, [(inner_u1 - inner_u0) / 220.0, 1].max.to_i].min
    mw = 42.0
    bay_w = (inner_u1 - inner_u0) / bays.to_f
    (1...bays).each do |k|
      mu = inner_u0 + bay_w * k
      z_top = transom_z ? transom_z[0] : inner_z1
      wall_box_offset(ents, origin, d, n, mu - mw / 2.0, mu + mw / 2.0, inner_z0, z_top, va + 4.0, vb - 4.0, mats[:frame], '中梃')
      if transom_z
        wall_box_offset(ents, origin, d, n, mu - mw / 2.0, mu + mw / 2.0, transom_z[1], inner_z1, va + 6.0, vb - 6.0, mats[:frame], '上亮梃')
      end
    end

    # 各格开启扇内框与玻璃
    z_bands = transom_z ? [[inner_z0, transom_z[0], true], [transom_z[1], inner_z1, false]] : [[inner_z0, inner_z1, true]]
    z_bands.each do |za, zb, with_sash|
      next if zb - za < 20
      (0...bays).each do |k|
        ua = inner_u0 + bay_w * k + (k.zero? ? 0.0 : mw / 2.0)
        ub = inner_u0 + bay_w * (k + 1) - (k == bays - 1 ? 0.0 : mw / 2.0)
        next if ub - ua < 20
        operable = with_sash && (bays == 1 || k.zero? || k == bays - 1)
        if operable && ub - ua > 140 && zb - za > 140
          sf = 28.0
          sd = [fd - 22.0, 40.0].max
          sva = v_center - sd / 2.0
          svb = v_center + sd / 2.0
          wall_box_offset(ents, origin, d, n, ua, ua + sf, za, zb, sva, svb, mats[:frame], '扇框')
          wall_box_offset(ents, origin, d, n, ub - sf, ub, za, zb, sva, svb, mats[:frame], '扇框')
          wall_box_offset(ents, origin, d, n, ua + sf, ub - sf, za, za + sf, sva, svb, mats[:frame], '扇框')
          wall_box_offset(ents, origin, d, n, ua + sf, ub - sf, zb - sf, zb, sva, svb, mats[:frame], '扇框')
          wall_box_offset(ents, origin, d, n, ua + sf, ub - sf, za + sf, zb - sf, v_center - 6.0, v_center + 6.0, mats[:glass], '玻璃')
        else
          wall_box_offset(ents, origin, d, n, ua, ub, za, zb, v_center - 6.0, v_center + 6.0, mats[:glass], '玻璃')
        end
      end
    end
  end

  # 构建完整窗组件（标准分格窗 / 飘窗 bay / 百叶窗 louver / 玻璃幕墙 curtain）
  def self.build_window_unit(ents, plan, origin, d, n, a, b, z_sill, z_head, wall_t, o, mats)
    w = b - a
    h = z_head - z_sill
    return if w < 40 || h < 40
    wstyle = (o['window_style'] || (o['bay_depth'].to_f > 0 ? 'bay' : 'casement')).to_s
    case wstyle
    when 'bay'
      depth = o['bay_depth'].to_f > 50 ? o['bay_depth'].to_f : 600.0
      sign = outward_sign(plan, origin, d, n, (a + b) / 2.0, wall_t / 2.0, o['bay_side'])
      v_in = -sign * (wall_t / 2.0)
      v_wall_out = sign * (wall_t / 2.0)
      v_front = sign * (wall_t / 2.0 + depth)
      slab_t = [100.0, [z_sill, 100.0].max].min
      # 飘窗底台板（从内墙面齐平伸出到外挑边）与顶盖板（外挑遮阳顶板）
      wall_box_offset(ents, origin, d, n, a - 50.0, b + 50.0, [z_sill - slab_t, z_sill - 100.0].max, z_sill, v_in, v_front + sign * 20.0, mats[:slab], '飘窗台板') if z_sill >= 80.0
      wall_box_offset(ents, origin, d, n, a - 60.0, b + 60.0, z_head, z_head + 100.0, v_wall_out, v_front + sign * 40.0, mats[:slab], '飘窗顶板')
      # 正面分格窗
      v_fc = v_front - sign * 38.0
      build_divided_window_panel(ents, origin, d, n, a, b, z_sill, z_head, v_fc, mats, { bays: o['mullions'] })
      # 左右两侧转角侧窗（沿法向方向展开）
      side_len = (v_front - v_wall_out).abs - 38.0
      if side_len > 80.0
        side_d = [n[0] * sign, n[1] * sign]
        side_n = [-side_d[1], side_d[0]]
        [a + 25.0, b - 25.0].each do |u_pos|
          s_org = [origin[0] + d[0] * u_pos + n[0] * v_wall_out, origin[1] + d[1] * u_pos + n[1] * v_wall_out]
          build_divided_window_panel(ents, s_org, side_d, side_n, 0.0, side_len, z_sill, z_head, 0.0, mats, { bays: 1, transom: false, frame_depth: 50.0 })
        end
      end
    when 'louver'
      f = [45.0, w * 0.15, h * 0.15].min
      wall_box(ents, origin, d, n, a, a + f, z_sill, z_head, 76.0, mats[:frame], '百叶外框')
      wall_box(ents, origin, d, n, b - f, b, z_sill, z_head, 76.0, mats[:frame], '百叶外框')
      wall_box(ents, origin, d, n, a + f, b - f, z_sill, z_sill + f, 76.0, mats[:frame], '百叶外框')
      wall_box(ents, origin, d, n, a + f, b - f, z_head - f, z_head, 76.0, mats[:frame], '百叶外框')
      muls = [(w / 1000.0).floor, 1].max
      (1...muls).each do |k|
        mu = a + (w / muls.to_f) * k
        wall_box(ents, origin, d, n, mu - 18.0, mu + 18.0, z_sill + f, z_head - f, 60.0, mats[:frame], '百叶竖梃')
      end
      zc = z_sill + f + 35.0
      while zc < z_head - f - 20.0
        wall_box(ents, origin, d, n, a + f, b - f, zc, zc + 14.0, 62.0, mats[:frame], '百叶片')
        zc += 75.0
      end
    when 'curtain'
      cols = [[(w / 1200.0).round, 1].max, [(w / 300.0).to_i, 1].max].min
      rows = [[(h / 1500.0).round, 1].max, [(h / 300.0).to_i, 1].max].min
      mw = 56.0
      md = [wall_t * 0.65, 130.0].max
      (0..cols).each do |k|
        mu = a + (w - mw) * (k.to_f / cols)
        wall_box(ents, origin, d, n, mu, mu + mw, z_sill, z_head, md, mats[:frame], '幕墙竖挺')
      end
      (0..rows).each do |r_i|
        mz = z_sill + (h - mw) * (r_i.to_f / rows)
        wall_box(ents, origin, d, n, a, b, mz, mz + mw, md - 16.0, mats[:frame], '幕墙横梁')
      end
      wall_box(ents, origin, d, n, a + mw / 2.0, b - mw / 2.0, z_sill + mw / 2.0, z_head - mw / 2.0, 16.0, mats[:glass], '幕墙玻璃')
    else
      build_divided_window_panel(ents, origin, d, n, a, b, z_sill, z_head, 0.0, mats, { bays: o['mullions'] })
    end
  end

  # 构建精细门组件（门套框 + 单开/双开门扇 / 双轨有框玻璃推拉门 / 卷帘门）
  def self.build_door_unit(ents, origin, d, n, a, b, z0, z_head, wall_t, o, mats)
    w = b - a
    h = z_head - z0
    return if w < 80 || h < 80
    jamb_w = [45.0, w * 0.1].min
    jamb_d = wall_t + 20.0
    wall_box(ents, origin, d, n, a, a + jamb_w, z0, z_head, jamb_d, mats[:frame], '门套')
    wall_box(ents, origin, d, n, b - jamb_w, b, z0, z_head, jamb_d, mats[:frame], '门套')
    wall_box(ents, origin, d, n, a + jamb_w, b - jamb_w, z_head - jamb_w, z_head, jamb_d, mats[:frame], '门套上槛')

    ua = a + jamb_w
    ub = b - jamb_w
    zb = z_head - jamb_w
    return if ub - ua < 40 || zb - z0 < 40

    case o['style'].to_s
    when 'sliding'
      panels = ub - ua >= 2600.0 ? 4 : 2
      pw = (ub - ua) / panels.to_f + 24.0
      st = [42.0, pw * 0.15].min
      (0...panels).each do |idx|
        track_v = idx.even? ? -16.0 : 16.0
        pa = ua + (ub - ua - pw) * (idx.to_f / [panels - 1, 1].max)
        pb = pa + pw
        wall_box_offset(ents, origin, d, n, pa, pa + st, z0 + 6.0, zb - 4.0, track_v - 14.0, track_v + 14.0, mats[:frame], '推拉门边框')
        wall_box_offset(ents, origin, d, n, pb - st, pb, z0 + 6.0, zb - 4.0, track_v - 14.0, track_v + 14.0, mats[:frame], '推拉门边框')
        wall_box_offset(ents, origin, d, n, pa + st, pb - st, z0 + 6.0, z0 + 6.0 + st, track_v - 14.0, track_v + 14.0, mats[:frame], '推拉门下框')
        wall_box_offset(ents, origin, d, n, pa + st, pb - st, zb - 4.0 - st, zb - 4.0, track_v - 14.0, track_v + 14.0, mats[:frame], '推拉门上框')
        wall_box_offset(ents, origin, d, n, pa + st, pb - st, z0 + 6.0 + st, zb - 4.0 - st, track_v - 5.0, track_v + 5.0, mats[:glass], '推拉门玻璃')
      end
    when 'roller'
      box_h = [240.0, h * 0.2].min
      wall_box(ents, origin, d, n, ua, ub, zb - box_h, zb, [wall_t * 0.8, 180.0].max, mats[:frame], '卷帘罩箱')
      wall_box(ents, origin, d, n, ua + 8.0, ub - 8.0, z0, zb - box_h, 24.0, mats[:frame], '卷帘门片')
    else
      leaves = o['leaves'].to_i >= 2 || (ub - ua) >= 1350.0 ? 2 : 1
      if leaves == 2
        mid = (ua + ub) / 2.0
        wall_box(ents, origin, d, n, ua + 3.0, mid - 3.0, z0 + 4.0, zb - 3.0, 44.0, mats[:door], '门扇左')
        wall_box(ents, origin, d, n, mid + 3.0, ub - 3.0, z0 + 4.0, zb - 3.0, 44.0, mats[:door], '门扇右')
      else
        wall_box(ents, origin, d, n, ua + 3.0, ub - 3.0, z0 + 4.0, zb - 3.0, 44.0, mats[:door], '门扇')
      end
    end
  end

  # 弧形墙：plan.json 用 curve（圆心 / 半径 / 起止角）记录中心线，建模前按弧线采样成若干段直墙，
  # 并把弧形墙上的门窗洞口按弧长区间映射到对应弦段，实现平滑弧面开洞。
  # 步长与 id 规则必须和 cad 技能 plan_curve.expand_curved_walls 一致：plan_verify 用 python 侧展开后的
  # plan 核对本函数建出来的模型，两边一漂移，核对就会整片报「墙 W1：模型里没有」。
  def self.expand_curved_walls(walls, openings = [], step_deg = 5.0)
    by_wall = openings.group_by { |o| o['wall'] }
    curved_ids = {}
    out_walls = []
    out_openings = []

    walls.each do |wall|
      curve = wall['curve']
      unless curve.is_a?(Hash)
        out_walls << wall
        next
      end

      wid = wall['id']
      begin
        cx, cy = curve['center'].map { |v| Float(v) }
        radius = Float(curve['radius'])
        a0 = Float(curve['start_angle']) * Math::PI / 180.0
        a1 = Float(curve['end_angle']) * Math::PI / 180.0
      rescue TypeError, NoMethodError, ArgumentError
        # curve 字段残缺（手改过的 plan.json）：按普通墙建，不能把整面墙丢掉
        out_walls << wall
        next
      end
      curved_ids[wid] = true
      dir = curve['direction'].to_i.negative? ? -1 : 1
      sweep = (a1 - a0).abs
      sweep = 2 * Math::PI if sweep < 1e-6
      steps = [((sweep * 180.0 / Math::PI) / step_deg).ceil, 2].max
      points = (0..steps).map do |i|
        angle = a0 + dir * sweep * i / steps
        [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]
      end
      base = wall.reject { |key, _| key == 'curve' }
      seg_arc = radius * sweep / steps
      wall_ops = by_wall[wid] || []

      (0...(points.length - 1)).each do |i|
        seg_id = "#{wid}-#{i + 1}"
        p0 = points[i]
        p1 = points[i + 1]
        chord_len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        out_walls << base.merge('id' => seg_id, 'start' => p0, 'end' => p1)

        seg_s0 = i * seg_arc
        seg_s1 = (i + 1) * seg_arc
        scale = seg_arc > 1e-6 ? (chord_len / seg_arc) : 1.0
        wall_ops.each do |o|
          os0 = o['offset'].to_f
          os1 = os0 + o['width'].to_f
          ov0 = [seg_s0, os0].max
          ov1 = [seg_s1, os1].min
          if ov1 - ov0 > 5.0
            out_openings << o.merge('wall' => seg_id, 'offset' => (ov0 - seg_s0) * scale, 'width' => (ov1 - ov0) * scale)
          end
        end
      end
    end

    openings.each { |o| out_openings << o unless curved_ids[o['wall']] }
    [out_walls, out_openings]
  end

  # 墙体实心段：[u0, u1] 扣掉柱子占的区段（column_spans）后逐段建。柱位不出墙体，由柱子自己占位，
  # 否则墙和柱是两个重叠的实体，体积和布尔运算都会出问题
  def self.build_floor(root, floor, opts, mats, tags, warnings, counters)
    z = floor[:z].to_f
    plan = floor[:plan]
    storey_h = (plan.dig('storey', 'height') || 2800).to_f
    walls, expanded_openings = expand_curved_walls(plan['walls'] || [], plan['openings'] || [])
    openings = expanded_openings.group_by { |o| o['wall'] }
    key = floor[:level].nil? ? nil : floor[:level].to_s
    suffix = floor[:name] ? " #{floor[:name]}" : ''

    walls.each do |w|
      attempt(warnings, "墙 #{w['id']}", root.entities) do
        sx, sy = w['start']
        ex, ey = w['end']
        len = Math.hypot(ex - sx, ey - sy)
        next warnings << "墙 #{w['id']} 长度为 0，已跳过" if len < 1
        d = [(ex - sx) / len, (ey - sy) / len]
        n = [-d[1], d[0]]
        t = w['thickness'].to_f
        h = (w['height'] || storey_h).to_f
        spans = w['column_spans'] || []

        wg = root.entities.add_group
        wg.name = "墙 #{w['id']}#{suffix}"
        wg.layer = tags[:wall]
        wg.set_attribute(DICT, 'kind', 'wall')
        wg.set_attribute(DICT, 'floor', key) if key
        wg.set_attribute(DICT, 'id', w['id'])
        wg.set_attribute(DICT, 'length', len)
        wg.set_attribute(DICT, 'thickness', t)
        wg.set_attribute(DICT, 'height', h)

        cursor = 0.0
        (openings[w['id']] || []).sort_by { |o| o['offset'].to_f }.each do |o|
          a = [[o['offset'].to_f, 0.0].max, len].min
          b = [[a + o['width'].to_f, 0.0].max, len].min
          sill = o['sill'].to_f
          head = [sill + o['height'].to_f, h].min
          if a < cursor - 1
            warnings << "洞口 #{o['id']} 与前一个洞口重叠，已按顺序拼接"
            a = cursor
          end
          solid_box(wg.entities, [sx, sy], d, n, cursor, a, z, z + h, t, mats[:wall], '墙段', spans) if a > cursor
          solid_box(wg.entities, [sx, sy], d, n, a, b, z, z + sill, t, mats[:wall], '窗台', spans) if sill > 1
          solid_box(wg.entities, [sx, sy], d, n, a, b, z + head, z + h, t, mats[:wall], '过梁', spans) if head < h - 1
          cursor = [cursor, b].max

          og = root.entities.add_group
          og.name = "#{o['type'] == 'window' ? '窗' : (o['type'] == 'door' ? '门' : '洞口')} #{o['id']}#{suffix}"
          og.layer = tags[:open]
          og.set_attribute(DICT, 'kind', o['type'])
          og.set_attribute(DICT, 'floor', key) if key
          og.set_attribute(DICT, 'id', o['id'])
          og.set_attribute(DICT, 'wall', w['id'])
          og.set_attribute(DICT, 'width', b - a)
          og.set_attribute(DICT, 'sill', sill)
          og.set_attribute(DICT, 'height', head - sill)
          case o['type']
          when 'window'
            og.set_attribute(DICT, 'window_style', (o['window_style'] || (o['bay_depth'].to_f > 0 ? 'bay' : 'casement')).to_s)
            win_head = o['spanning'].to_s == 'lower' && o['full_height'].to_f > (head - sill) ? (z + sill + o['full_height'].to_f) : (z + head)
            build_window_unit(og.entities, plan, [sx, sy], d, n, a, b, z + sill, win_head, t, o, mats) if opts[:include_windows]
          when 'door'
            og.set_attribute(DICT, 'door_style', (o['style'] || 'swing').to_s)
            build_door_unit(og.entities, [sx, sy], d, n, a, b, z + sill, z + head, t, o, mats) if opts[:include_doors]
          end
          # 不生成门窗构件（或无门扇过道）时组会是空的，SketchUp 会自动删掉空组；放一个辅助点保住它，measure 才读得到
          og.entities.add_cpoint(pt(sx + d[0] * (a + b) / 2.0, sy + d[1] * (a + b) / 2.0, z + sill)) if og.entities.length.zero?
          counters[:openings] += 1
        end
        solid_box(wg.entities, [sx, sy], d, n, cursor, len, z, z + h, t, mats[:wall], '墙段', spans) if len > cursor + 1
        # 墙整段都在柱子里时组是空的，SketchUp 会删掉空组；放一个辅助点保住它，measure 才读得到
        wg.entities.add_cpoint(pt(sx, sy, z)) if wg.entities.length.zero?
      end
    end

    (plan['columns'] || []).each do |c|
      attempt(warnings, "柱 #{c['id']}", root.entities) do
        cx, cy = c['center']
        cg = column_box(root.entities, cx, cy, c['width'].to_f, c['depth'].to_f, z, z + (c['height'] || storey_h).to_f, mats[:column], "柱 #{c['id']}#{suffix}")
        next unless cg
        cg.layer = tags[:column]
        cg.set_attribute(DICT, 'kind', 'column')
        cg.set_attribute(DICT, 'floor', key) if key
        cg.set_attribute(DICT, 'id', c['id'])
        counters[:columns] += 1
      end
    end

    (plan['rooms'] || []).each do |room|
      attempt(warnings, "房间 #{room['id']}", root.entities) do
        poly = room['polygon'] || []
        next if poly.length < 3
        wet = room['name'].to_s =~ WET_ROOM
        stair = room['type'] == 'stair'
        is_void = room['type'] == 'void'
        # 楼梯间 / 电梯井是通高洞口（不是最底层就不铺地面），挑空区（void）本层也不铺地面；两者都不做顶棚
        if opts[:include_floors] && !is_void && !(stair && !floor[:bottom])
          holes = (room['column_cuts'] || []).map { |cut| cut['polygon'] }
          # 下一层的楼梯从下面穿上来：底层以上在楼梯洞口处不铺地面。
          # stair_cuts 是按本层识别的楼梯算的，只取和下一层「通上来的楼梯」洞口重合（中心相距 < 500）的那几块
          if !floor[:bottom] && opts[:include_stairs]
            below = stair_holes(floor[:below_plan], plan).map { |h| centroid(h) }
            (room['stair_cuts'] || []).each do |cut|
              hole = (plan['stairs'] || []).find { |s| s['id'] == cut['stair'] }
              next unless hole && hole['hole']
              c = centroid(hole['hole'])
              holes << cut['polygon'] if below.any? { |b| Math.hypot(b[0] - c[0], b[1] - c[1]) < 500 }
            end
          end
          fg, _face = floor_face(root.entities, poly, z, wet ? mats[:floor_wet] : mats[:floor_dry], "地面 #{room['name']}#{suffix}", true, holes)
          fg.layer = tags[:floor]
          fg.set_attribute(DICT, 'kind', 'floor')
          fg.set_attribute(DICT, 'floor', key) if key
          fg.set_attribute(DICT, 'id', room['id'])
          fg.set_attribute(DICT, 'name', room['name'])
          area = (fg.entities.grep(Sketchup::Face).sum(&:area) * 0.00064516).round(2)
          counters[:rooms] << { id: room['id'], name: room['name'], area_m2: area, plan_area_m2: room['area_m2'] }
        end
        # 顶棚只做最上面一层：其他层的顶就是上一层的地面。上面一层是屋顶层（只有楼梯间、机房）时，
        # 屋顶层的地面盖不住本层，这一层也要做顶棚；如果上一层对应位置是挑空区，顶棚把挑空洞挖掉
        if opts[:include_ceilings] && !stair && !is_void && (floor[:top] || floor[:below_roof])
          ceil_holes = (room['column_cuts'] || []).map { |cut| cut['polygon'] } + void_holes(floor[:above_plan])
          cg, _ = floor_face(root.entities, poly, z + storey_h, mats[:ceiling], "顶棚 #{room['name']}#{suffix}", false, ceil_holes)
          cg.layer = tags[:ceil]
          cg.set_attribute(DICT, 'kind', 'ceiling')
          cg.set_attribute(DICT, 'floor', key) if key
          cg.set_attribute(DICT, 'id', room['id'])
        end
      end
    end
  end

  # 斜坡楔形体（无障碍坡道）：沿中心线 sa → sb，宽 width，顶面从 z0 升到 z1，底面落在 z_base
end
