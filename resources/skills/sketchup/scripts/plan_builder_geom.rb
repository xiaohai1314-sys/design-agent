# encoding: utf-8
# 几何图元：体块 / 面 / 墙段 / 栏杆 / 楔形体。都是纯几何，不碰业务数据。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  # ---------------------------------------------------------------- 几何

  # 水平多边形从 z0 挤到 z1；holes 是要挖空的块（楼梯洞口、柱位），做法同 floor_face
  def self.prism(ents, polygon, z0, z1, mat, name, holes = [])
    return nil if polygon.nil? || polygon.length < 3 || z1 - z0 < 1
    grp = ents.add_group
    grp.name = name
    outer = grp.entities.add_face(polygon.map { |x, y| pt(x, y, z0) })
    (holes || []).each do |hole|
      next if hole.nil? || hole.length < 3
      begin
        inner = grp.entities.add_face(hole.map { |x, y| pt(x, y, z0) })
        inner.erase! if inner && inner.valid? && inner != outer
      rescue StandardError
        next
      end
    end
    grp.entities.grep(Sketchup::Face).to_a.each do |f|
      next unless f.valid?
      f.reverse! if f.normal.z < 0
      f.pushpull(mm(z1 - z0))
    end
    paint(grp, mat)
    grp
  end

  # 竖直方柱：以 (x, y) 为中心、截面 size × size，从 z0 到 z1
  def self.post_box(ents, x, y, z0, z1, size, mat, name)
    return nil if z1 - z0 < 1
    grp = ents.add_group
    grp.name = name
    h = size / 2.0
    face = grp.entities.add_face([pt(x - h, y - h, z0), pt(x + h, y - h, z0), pt(x + h, y + h, z0), pt(x - h, y + h, z0)])
    if face
      face.reverse! if face.normal.z < 0
      face.pushpull(mm(z1 - z0))
    end
    paint(grp, mat)
    grp
  end

  # 栏杆 / 栏板：支持四种样式（style）：
  # - picket（默认）：立杆（净距 ≤ 110，GB 50352）+ 顶扶手 + 下横杆，支持斜段（梯段扶手）
  # - solid：实心栏板（厚 thickness，默认 120）+ 压顶条（宽 +30、高 50）
  # - glass：立柱（间距 ≤ 1200）+ 顶扶手 + 下卡槽 + 16mm 半透夹胶玻璃嵌板
  # - louver：外框立柱 + 上下横杆 + 水平等距百叶条（空调机位 / 设备阳台）
  def self.railing_strip(ents, points, base_z, height, mat, name, size = 40.0, style = 'picket', extra = {})
    pts = points || []
    mode = (style || 'picket').to_s
    glass_mat = extra[:glass_mat] || mat
    cap_mat = extra[:cap_mat] || mat
    thickness = (extra[:thickness] || 120.0).to_f
    gap = 110.0
    rail = size + 10.0
    post_top = [height - rail, 0.0].max
    built = 0
    (0...(pts.length - 1)).each do |k|
      a = pts[k]
      b = pts[k + 1]
      dx = b[0].to_f - a[0].to_f
      dy = b[1].to_f - a[1].to_f
      length = Math.hypot(dx, dy)
      next if length < 1
      d = [dx / length, dy / length]
      nrm = [-d[1], d[0]]
      za = base_z + a[2].to_f
      zb = base_z + b[2].to_f
      grp = ents.add_group
      grp.name = name
      grp.set_attribute(DICT, 'railing_style', mode)

      case mode
      when 'solid'
        body_h = [height - 50.0, 10.0].max
        if (za - zb).abs < 1.0
          wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, 0.0, length, za, za + body_h, thickness, mat, '实心栏板')
          wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, 0.0, length, za + body_h, za + height, thickness + 30.0, cap_mat, '压顶') if height > body_h
        else
          face = grp.entities.add_face([pt(a[0], a[1], za), pt(b[0], b[1], zb), pt(b[0], b[1], zb + height), pt(a[0], a[1], za + height)])
          face.pushpull(mm(thickness)) if face
          paint(grp, mat)
        end
      when 'glass'
        post_s = [size, 50.0].max
        [[height - rail, height], [0.0, 35.0]].each do |z0, z1|
          next if z1 - z0 < 1
          if (za - zb).abs < 1.0
            wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, 0.0, length, za + z0, za + z1, post_s, cap_mat, '扶手')
          else
            face = grp.entities.add_face([pt(a[0], a[1], za + z0), pt(b[0], b[1], zb + z0), pt(b[0], b[1], zb + z1), pt(a[0], a[1], za + z1)])
            face.pushpull(mm(post_s)) if face
          end
        end
        n_posts = [(length / 1200.0).ceil, 1].max
        (0..n_posts).each do |i|
          t = i.to_f / n_posts
          z = za + (zb - za) * t
          post_box(grp.entities, a[0].to_f + dx * t, a[1].to_f + dy * t, z, z + post_top, post_s, cap_mat, '立柱')
        end
        if (za - zb).abs < 1.0 && length > post_s + 20.0 && post_top > 50.0
          wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, post_s / 2.0, length - post_s / 2.0, za + 40.0, za + post_top - 5.0, 16.0, glass_mat, '玻璃栏板')
        end
      when 'louver'
        post_s = [size, 45.0].max
        wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, 0.0, length, za, za + size, post_s, mat, '下框')
        wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, 0.0, length, za + post_top, za + height, post_s, mat, '上框')
        n_posts = [(length / 1000.0).ceil, 1].max
        (0..n_posts).each do |i|
          t = i.to_f / n_posts
          post_box(grp.entities, a[0].to_f + dx * t, a[1].to_f + dy * t, za + size, za + post_top, post_s, mat, '立框')
        end
        z_cur = size + 50.0
        while z_cur < post_top - 25.0
          wall_box(grp.entities, [a[0].to_f, a[1].to_f], d, nrm, 10.0, [length - 10.0, 20.0].max, za + z_cur, za + z_cur + 16.0, 60.0, mat, '百叶条')
          z_cur += 85.0
        end
      else
        # 扶手和下横杆：竖直平面挤出，和原来的栏板同一做法
        [[height - rail, height], [0.0, size]].each do |z0, z1|
          next if z1 - z0 < 1
          face = grp.entities.add_face([pt(a[0], a[1], za + z0), pt(b[0], b[1], zb + z0), pt(b[0], b[1], zb + z1), pt(a[0], a[1], za + z1)])
          face.pushpull(mm(rail)) if face
        end
        # 立杆：从下横杆顶到扶手底。按净距反算根数，间距只小不大，保证净距不超过 110
        n = [(length / (gap + size)).ceil, 1].max
        (0..n).each do |i|
          t = i.to_f / n
          z = za + (zb - za) * t
          post_box(grp.entities, a[0].to_f + dx * t, a[1].to_f + dy * t, z + size, z + post_top, size, mat, '立杆')
        end
        paint(grp, mat)
      end
      built += 1
    end
    built
  end

  def self.centroid(poly)
    xs = poly.map { |p| p[0].to_f }
    ys = poly.map { |p| p[1].to_f }
    [xs.sum / xs.length, ys.sum / ys.length]
  end

  def self.inside?(point, poly)
    x, y = point
    inside = false
    j = poly.length - 1
    poly.each_with_index do |pi, i|
      xi, yi = pi[0].to_f, pi[1].to_f
      xj, yj = poly[j][0].to_f, poly[j][1].to_f
      inside = !inside if ((yi > y) != (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi)
      j = i
    end
    inside
  end

  # 本层哪几部楼梯真的通到上一层：洞口中心落在上一层外轮廓里的才算
  # （屋顶层只有楼梯间时，另一部楼梯到顶层就停了，不能往屋面上开洞、也不该建到屋面上去）
  def self.slab_prism(ents, polygon, thickness, mat, name)
    return nil if polygon.nil? || polygon.length < 3 || thickness < 1
    grp = ents.add_group
    grp.name = name
    top = polygon.map { |p| pt(p[0], p[1], p[2]) }
    low = polygon.map { |p| pt(p[0], p[1], p[2] - thickness) }
    grp.entities.add_face(top)
    grp.entities.add_face(low.reverse)
    n = polygon.length
    (0...n).each do |i|
      j = (i + 1) % n
      grp.entities.add_face([top[i], top[j], low[j], low[i]])
    end
    paint(grp, mat)
    grp
  end

  # 去掉相邻重合点（含首尾）。SketchUp 的 add_face 碰到重合点直接抛 ArgumentError，
  # 在 attempt 里会把整块屋顶回滚掉；老版本 plan.json 的三角山墙就带重合点
  def self.dedupe_points(poly, tol = 1.0)
    out = []
    poly.each do |p|
      next if out.any? && Math.sqrt((0..2).sum { |k| (p[k] - out[-1][k])**2 }) <= tol
      out << p
    end
    out.pop while out.length > 1 && Math.sqrt((0..2).sum { |k| (out[0][k] - out[-1][k])**2 }) <= tol
    out
  end

  # Newell 法向（单位向量）；点数不足或退化时返回 nil
  def self.newell(poly)
    nx = ny = nz = 0.0
    poly.each_with_index do |p, i|
      q = poly[(i + 1) % poly.length]
      nx += (p[1] - q[1]) * (p[2] + q[2])
      ny += (p[2] - q[2]) * (p[0] + q[0])
      nz += (p[0] - q[0]) * (p[1] + q[1])
    end
    len = Math.sqrt(nx * nx + ny * ny + nz * nz)
    len < 1e-9 ? nil : [nx / len, ny / len, nz / len]
  end

  # 把点投回它们的拟合平面。plan.json 坐标按 0.1mm 取整，斜面上 4 个点以上的多边形取整后会偏离平面 ~0.05mm，
  # 超过 SketchUp 的共面容差（0.001 英寸 ≈ 0.025mm），add_face 报「Points are not planar」，整块屋顶被回滚。
  # 斜面只改 z（xy 不动，相邻坡面的公共边还对得上）；竖直面（山墙）沿法向投
  def self.planarize(poly)
    return poly if poly.length < 4
    n = newell(poly)
    return poly unless n
    c = (0..2).map { |k| poly.sum { |p| p[k] } / poly.length }
    poly.map do |p|
      d = (p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2]
      if n[2].abs > 0.2
        [p[0], p[1], p[2] - d / n[2]]
      else
        [p[0] - d * n[0], p[1] - d * n[1], p[2] - d * n[2]]
      end
    end
  end

  # 山墙厚度：和山墙底边平行、离得不超过一个墙厚、沿长度方向有重叠的那面墙的厚度；找不到用 200
  def self.wall_box(ents, origin, d, n, u0, u1, z0, z1, t, mat, name)
    wall_box_offset(ents, origin, d, n, u0, u1, z0, z1, -t / 2.0, t / 2.0, mat, name)
  end

  # 沿墙方向带偏心范围的长方体：沿法向 n 取 [v0, v1]（用于双轨推拉扇、外挑飘窗、门套、立面线脚）
  def self.wall_box_offset(ents, origin, d, n, u0, u1, z0, z1, v0, v1, mat, name)
    return nil if u1 - u0 < 1 || z1 - z0 < 1 || (v1 - v0).abs < 1
    va, vb = v0 < v1 ? [v0, v1] : [v1, v0]
    grp = ents.add_group
    grp.name = name
    corners = [[u0, va], [u1, va], [u1, vb], [u0, vb]].map do |u, v|
      pt(origin[0] + d[0] * u + n[0] * v, origin[1] + d[1] * u + n[1] * v, z0)
    end
    face = grp.entities.add_face(corners)
    if face
      face.reverse! if face.normal.z < 0
      face.pushpull(mm(z1 - z0))
    end
    paint(grp, mat)
    grp
  end

  # 判断墙外侧法向符号（+1 或 -1）：优先用显式 side；否则看两侧探点哪边不落在室内房间里
  def self.outward_sign(plan, origin, d, n, u_mid, half_t, preferred = nil)
    return preferred.to_i if [1, -1].include?(preferred.to_i) && !preferred.nil?
    rooms = (plan && plan['rooms']) || []
    probe = half_t + 220.0
    mx = origin[0] + d[0] * u_mid
    my = origin[1] + d[1] * u_mid
    pos_in = rooms.any? { |r| (r['polygon'] || []).length >= 3 && inside?([mx + n[0] * probe, my + n[1] * probe], r['polygon']) }
    neg_in = rooms.any? { |r| (r['polygon'] || []).length >= 3 && inside?([mx - n[0] * probe, my - n[1] * probe], r['polygon']) }
    return -1 if pos_in && !neg_in
    return 1 if neg_in && !pos_in
    outline = plan && plan.dig('roof', 'outline')
    if outline && outline.length >= 3
      cx, cy = centroid(outline)
      return (mx - cx) * n[0] + (my - cy) * n[1] >= 0 ? 1 : -1
    end
    1
  end

  # 在指定法向中心 v_center 处生成精细分格窗（外框 + 竖中梃 + 上亮横档 + 扇内框 + 玻璃）
  def self.solid_box(ents, origin, d, n, u0, u1, z0, z1, t, mat, name, spans)
    pieces = [[u0, u1]]
    (spans || []).each do |a, b|
      a = a.to_f
      b = b.to_f
      pieces = pieces.flat_map do |p0, p1|
        next [[p0, p1]] if b <= p0 || a >= p1
        [[p0, [a, p1].min], [[b, p0].max, p1]].select { |x, y| y - x > 1 }
      end
    end
    pieces.each { |p0, p1| wall_box(ents, origin, d, n, p0, p1, z0, z1, t, mat, name) }
  end

  # 柱子：轴对齐矩形截面，从 z0 挤到 z1
  def self.column_box(ents, cx, cy, w, d, z0, z1, mat, name)
    return nil if w < 1 || d < 1 || z1 - z0 < 1
    grp = ents.add_group
    grp.name = name
    corners = [[-w / 2.0, -d / 2.0], [w / 2.0, -d / 2.0], [w / 2.0, d / 2.0], [-w / 2.0, d / 2.0]].map do |u, v|
      pt(cx + u, cy + v, z0)
    end
    face = grp.entities.add_face(corners)
    if face
      face.reverse! if face.normal.z < 0
      face.pushpull(mm(z1 - z0))
    end
    paint(grp, mat)
    grp
  end

  # holes：要从地面里挖掉的块（柱子凸出墙面的部分）。先画外轮廓，再在同一平面上画每个块并删掉块形成的面，
  # 块在轮廓内部时成洞，贴着轮廓边时成缺口。measure 读的是组里所有面的面积之和，等于扣柱后的净面积。
  def self.floor_face(ents, polygon, z, mat, name, up = true, holes = [])
    grp = ents.add_group
    grp.name = name
    face = grp.entities.add_face(polygon.map { |x, y| pt(x, y, z) })
    (holes || []).each do |hole|
      next if hole.length < 3
      begin
        inner = grp.entities.add_face(hole.map { |x, y| pt(x, y, z) })
        inner.erase! if inner && inner.valid?
      rescue StandardError
        next
      end
    end
    grp.entities.grep(Sketchup::Face).each do |f|
      f.reverse! if (f.normal.z < 0) == up
      f.material = mat
      f.back_material = mat
    end
    face = grp.entities.grep(Sketchup::Face).max_by(&:area)
    [grp, face]
  end

  def self.wedge_prism(ents, sa, sb, width, z0, z1, z_base, mat, name)
    dx = sb[0].to_f - sa[0].to_f
    dy = sb[1].to_f - sa[1].to_f
    len = Math.hypot(dx, dy)
    return nil if len < 10.0 || width < 10.0
    ux = dx / len
    uy = dy / len
    nx = -uy * (width / 2.0)
    ny = ux * (width / 2.0)
    zb = [z_base.to_f, [z0.to_f, z1.to_f].min - 60.0].min
    grp = ents.add_group
    grp.name = name
    t0 = pt(sa[0].to_f - nx, sa[1].to_f - ny, z0)
    t1 = pt(sb[0].to_f - nx, sb[1].to_f - ny, z1)
    t2 = pt(sb[0].to_f + nx, sb[1].to_f + ny, z1)
    t3 = pt(sa[0].to_f + nx, sa[1].to_f + ny, z0)
    b0 = pt(sa[0].to_f - nx, sa[1].to_f - ny, zb)
    b1 = pt(sb[0].to_f - nx, sb[1].to_f - ny, zb)
    b2 = pt(sb[0].to_f + nx, sb[1].to_f + ny, zb)
    b3 = pt(sa[0].to_f + nx, sa[1].to_f + ny, zb)
    grp.entities.add_face([t0, t1, t2, t3])
    grp.entities.add_face([b3, b2, b1, b0])
    grp.entities.add_face([b0, b1, t1, t0])
    grp.entities.add_face([b1, b2, t2, t1])
    grp.entities.add_face([b2, b3, t3, t2])
    grp.entities.add_face([b3, b0, t0, t3])
    paint(grp, mat)
    grp
  end

  # 构建首层室外场地构件（局部勒脚基座、散水、室外台阶+垂带、无障碍坡道+挡坎+扶手）及平面外挑雨篷与装饰壁柱
end
