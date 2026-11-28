# encoding: utf-8
# 坡屋面：按 plan.json 的 roofs 把每块坡面挤成板，山墙补成墙。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  def self.gable_thickness(plan, a, b)
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    len = Math.hypot(dx, dy)
    return 200.0 if len < 1
    ux = dx / len
    uy = dy / len
    mx = (a[0] + b[0]) / 2.0
    my = (a[1] + b[1]) / 2.0
    best = nil
    (plan['walls'] || []).each do |w|
      sx, sy = w['start']
      ex, ey = w['end']
      wl = Math.hypot(ex - sx, ey - sy)
      next if wl < 1
      next if ((ex - sx) * ux + (ey - sy) * uy).abs / wl < 0.98
      th = w['thickness'].to_f
      next if th < 1
      next if ((mx - sx) * uy - (my - sy) * ux).abs > th + 1
      s = ((mx - sx) * (ex - sx) + (my - sy) * (ey - sy)) / wl
      next if s < -th || s > wl + th
      best = th if best.nil? || th > best
    end
    best || 200.0
  end

  # 坡屋面：每块屋顶的坡面按 120 厚板建，山墙按外墙厚度向屋里挤出（和下面的墙对齐）。
  # 坡面板竖直挤出，相邻两块在斜脊 / 天沟处共用同一个竖直切面，不穿插也不漏缝。
  # plan.json 里坡面的 z 是板底（结构面），外墙线处 = 层顶：板底贴着它（+1mm，和平屋面一样避开墙顶共面闪烁），
  # 板顶往上抬；厚度按垂直于坡面算，竖直方向是 thickness / cos(坡度)。山墙从层顶补到板底
  def self.build_pitched_roofs(root, floor, mats, tags, warnings, counters)
    plan = floor[:plan] || {}
    blocks = plan['roofs'] || []
    return if blocks.empty?
    eave_z = floor[:z].to_f + (plan.dig('storey', 'height') || 2800).to_f
    suffix = floor[:name] ? " #{floor[:name]}" : ''
    thickness = 120.0
    blocks.each do |block|
      name = block['name'] || '屋面'
      attempt(warnings, "坡屋面 #{name}", root.entities) do
        rg = root.entities.add_group
        rg.name = "坡屋面 #{name}#{suffix}"
        rg.layer = tags[:roof]
        rg.set_attribute(DICT, 'kind', 'roof')
        rg.set_attribute(DICT, 'name', name)
        rg.set_attribute(DICT, 'form', block['form']) if block['form']
        rg.set_attribute(DICT, 'pitch', block['pitch'].to_f) if block['pitch']
        (block['faces'] || []).each_with_index do |face, i|
          poly = planarize(dedupe_points(face.map { |p| [p[0].to_f, p[1].to_f, eave_z + p[2].to_f] }))
          next if poly.length < 3
          n = newell(poly)
          next warnings << "坡屋面 #{name} 坡面 #{i + 1} 退化（面积为 0），已跳过" unless n
          tv = thickness / [n[2].abs, 0.2].max
          top = poly.map { |p| [p[0], p[1], p[2] + 1 + tv] }
          slab_prism(rg.entities, top, tv, mats[:slab], "坡面 #{i + 1}")
        end
        (block['gables'] || []).each_with_index do |gable, i|
          poly = planarize(dedupe_points(gable.map { |p| [p[0].to_f, p[1].to_f, eave_z + p[2].to_f] }))
          next if poly.length < 3
          gg = rg.entities.add_group
          gg.name = "山墙 #{i + 1}"
          gt = gable_thickness(plan, poly[0], poly[1])
          face = gg.entities.add_face(poly.map { |p| pt(p[0], p[1], p[2]) })
          if face
            # 山墙立在外墙外皮上，往屋里挤一个墙厚（和下面那面墙对齐）；法向先转到朝屋里
            cx, cy = centroid(block['outline'] && block['outline'].length >= 3 ? block['outline'] : poly)
            v0 = face.vertices[0].position
            nrm = face.normal
            face.reverse! if nrm.x * (mm(cx) - v0.x) + nrm.y * (mm(cy) - v0.y) < 0
            face.pushpull(mm(gt))
            paint(gg, mats[:wall])
          end
        end
        counters[:roofs] += 1
      end
    end
  end

  # 沿墙方向的长方体：起点 origin，方向单位向量 d，法向 n，[u0,u1] 沿墙，[z0,z1] 高度，厚度 t（以中心线对称）
end
