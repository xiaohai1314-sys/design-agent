# encoding: utf-8
# 外立面构造：横向腰线 / 挑檐线脚、勒脚基座、首层基座贴面。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  def self.build_building_facade(root, plan_doc, floors, opts, mats, tags, warnings, counters)
    return unless opts[:include_facade]
    elev = plan_doc['elevation_info'] || {}
    return if elev.empty?

    # 1. 勒脚基座：仅当图上读到了负的室外地坪标高（且首层平面没有单独由 site.plinth 建局部基座）时，把底层外轮廓往下延到室外标高
    ground_z = elev['ground_elevation']
    bottom_floor = floors.find { |f| f[:bottom] } || floors.first
    bottom_site = bottom_floor && bottom_floor[:plan]['site']
    if ground_z && ground_z.to_f < -20.0 && !(bottom_site && bottom_site['plinth_built'])
      attempt(warnings, '立面勒脚基座', root.entities) do
        gz = ground_z.to_f
        bplan = bottom_floor[:plan]
        bz = bottom_floor[:z].to_f
        outline = bplan.dig('roof', 'outline')
        if outline && outline.length >= 3 && bz > gz + 10.0
          pg = root.entities.add_group
          pg.name = '立面勒脚'
          pg.layer = tags[:facade]
          pg.set_attribute(DICT, 'kind', 'facade')
          pg.set_attribute(DICT, 'subkind', 'plinth')
          cx, cy = centroid(outline)
          outline.each_with_index do |p0, i|
            p1 = outline[(i + 1) % outline.length]
            len = Math.hypot(p1[0].to_f - p0[0].to_f, p1[1].to_f - p0[1].to_f)
            next if len < 50.0
            d = [(p1[0].to_f - p0[0].to_f) / len, (p1[1].to_f - p0[1].to_f) / len]
            n = [-d[1], d[0]]
            mx = (p0[0].to_f + p1[0].to_f) / 2.0
            my = (p0[1].to_f + p1[1].to_f) / 2.0
            sign = (mx - cx) * n[0] + (my - cy) * n[1] >= 0 ? 1.0 : -1.0
            # 从外墙外皮往屋里退 200mm、往外凸 15mm 勒脚面
            v0, v1 = sign > 0 ? [-200.0, 15.0] : [-15.0, 200.0]
            wall_box_offset(pg.entities, [p0[0].to_f, p0[1].to_f], d, n, 0.0, len, gz, bz, v0, v1, mats[:wall_base], '勒脚段')
          end
          counters[:facades] += 1
        end
      end
    end

    # 2. 横向腰线 / 挑檐线脚（沿所在标高楼层的外轮廓绕一圈）
    (elev['cornices'] || []).each_with_index do |c, idx|
      cz = c['z'].to_f
      ch = [c['height'].to_f, 60.0].max
      proj = [c['projection'].to_f, 60.0].max
      target_f = floors.reverse.find { |f| !f[:roof] && cz >= f[:z].to_f - 100.0 } || bottom_floor
      outline = target_f && target_f[:plan].dig('roof', 'outline')
      next unless outline && outline.length >= 3
      attempt(warnings, "立面腰线 #{idx + 1}", root.entities) do
        cg = root.entities.add_group
        cg.name = "立面腰线 #{idx + 1}"
        cg.layer = tags[:facade]
        cg.set_attribute(DICT, 'kind', 'facade')
        cg.set_attribute(DICT, 'subkind', 'cornice')
        cx, cy = centroid(outline)
        outline.each_with_index do |p0, i|
          p1 = outline[(i + 1) % outline.length]
          len = Math.hypot(p1[0].to_f - p0[0].to_f, p1[1].to_f - p0[1].to_f)
          next if len < 50.0
          d = [(p1[0].to_f - p0[0].to_f) / len, (p1[1].to_f - p0[1].to_f) / len]
          n = [-d[1], d[0]]
          mx = (p0[0].to_f + p1[0].to_f) / 2.0
          my = (p0[1].to_f + p1[1].to_f) / 2.0
          sign = (mx - cx) * n[0] + (my - cy) * n[1] >= 0 ? 1.0 : -1.0
          v0, v1 = sign > 0 ? [0.0, proj] : [-proj, 0.0]
          wall_box_offset(cg.entities, [p0[0].to_f, p0[1].to_f], d, n, 0.0, len, cz, cz + ch, v0, v1, mats[:trim], '腰线段')
        end
        counters[:facades] += 1
      end
    end

    # 3. 首层 / 基座外墙材质分色贴面（厚度 8mm，扣掉门窗洞口，放在 DA_立面装饰，不改变原墙体积）
    (elev['facade_zones'] || []).select { |fz| fz['role'] == 'base' }.each_with_index do |zone, idx|
      zz0 = zone['z0'].to_f
      zz1 = zone['z1'].to_f
      next if zz1 - zz0 < 100.0
      attempt(warnings, "立面基座分色 #{idx + 1}", root.entities) do
        zg = root.entities.add_group
        zg.name = "立面基座饰面 #{idx + 1}"
        zg.layer = tags[:facade]
        zg.set_attribute(DICT, 'kind', 'facade')
        zg.set_attribute(DICT, 'subkind', 'cladding')
        floors.each do |fl|
          next if fl[:roof]
          fz = fl[:z].to_f
          fh = (fl[:plan].dig('storey', 'height') || 2800).to_f
          band_z0 = [zz0, fz].max
          band_z1 = [zz1, fz + fh].min
          next if band_z1 - band_z0 < 50.0
          fplan = fl[:plan]
          outline = fplan.dig('roof', 'outline')
          next unless outline && outline.length >= 3
          by_wall = (fplan['openings'] || []).group_by { |o| o['wall'] }
          (fplan['walls'] || []).each do |w|
            sx, sy = w['start']
            ex, ey = w['end']
            len = Math.hypot(ex - sx, ey - sy)
            next if len < 100.0
            d = [(ex - sx) / len, (ey - sy) / len]
            n = [-d[1], d[0]]
            half_t = w['thickness'].to_f / 2.0
            sign = outward_sign(fplan, [sx, sy], d, n, len / 2.0, half_t)
            # 只给真正朝室外的墙贴外饰面：墙外侧 150mm 探点不能落在任何房间里
            probe_x = sx + d[0] * (len / 2.0) + n[0] * sign * (half_t + 150.0)
            probe_y = sy + d[1] * (len / 2.0) + n[1] * sign * (half_t + 150.0)
            next if (fplan['rooms'] || []).any? { |rm| (rm['polygon'] || []).length >= 3 && inside?([probe_x, probe_y], rm['polygon']) }
            v0, v1 = sign > 0 ? [half_t + 1.0, half_t + 9.0] : [-half_t - 9.0, -half_t - 1.0]
            cur = 0.0
            (by_wall[w['id']] || []).sort_by { |o| o['offset'].to_f }.each do |o|
              oa = [[o['offset'].to_f, 0.0].max, len].min
              ob = [[oa + o['width'].to_f, 0.0].max, len].min
              os = fz + o['sill'].to_f
              oh = os + o['height'].to_f
              wall_box_offset(zg.entities, [sx, sy], d, n, cur, oa, band_z0, band_z1, v0, v1, mats[:wall_base], '饰面') if oa > cur + 10.0
              wall_box_offset(zg.entities, [sx, sy], d, n, oa, ob, band_z0, [os, band_z1].min, v0, v1, mats[:wall_base], '窗下饰面') if os > band_z0 + 10.0
              wall_box_offset(zg.entities, [sx, sy], d, n, oa, ob, [oh, band_z0].max, band_z1, v0, v1, mats[:wall_base], '窗上饰面') if oh < band_z1 - 10.0
              cur = [cur, ob].max
            end
            wall_box_offset(zg.entities, [sx, sy], d, n, cur, len, band_z0, band_z1, v0, v1, mats[:wall_base], '饰面') if len > cur + 10.0
          end
        end
        counters[:facades] += 1 if zg.entities.length > 0
        zg.erase! if zg.entities.length.zero?
      end
    end
  end

end
