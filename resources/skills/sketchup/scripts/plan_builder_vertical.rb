# encoding: utf-8
# 竖向构件：楼梯踏步 / 平台 / 扶手、阳台栏杆、楼板与洞口。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  def self.stairs_up(plan, above_plan)
    stairs = (plan && plan['stairs']) || []
    return [] if above_plan.nil?
    outline = above_plan.dig('roof', 'outline')
    return stairs if outline.nil? || outline.length < 3
    stairs.select { |s| s['hole'] && inside?(centroid(s['hole']), outline) }
  end

  def self.stair_holes(plan, above_plan)
    stairs_up(plan, above_plan).map { |s| s['hole'] }
  end

  def self.void_holes(plan)
    ((plan && plan['rooms']) || []).select { |r| r['type'] == 'void' && (r['polygon'] || []).length >= 3 }.map { |r| r['polygon'] }
  end

  # 楼梯、阳台栏杆、楼板、屋面与女儿墙（都是可选项，见 build 的 opts）
  def self.build_vertical(root, floor, opts, mats, tags, warnings, counters)
    z = floor[:z].to_f
    plan = floor[:plan]
    storey_h = (plan.dig('storey', 'height') || 2800).to_f
    key = floor[:level].nil? ? nil : floor[:level].to_s
    suffix = floor[:name] ? " #{floor[:name]}" : ''
    mark = lambda do |grp, kind, id|
      grp.set_attribute(DICT, 'kind', kind)
      grp.set_attribute(DICT, 'floor', key) if key
      grp.set_attribute(DICT, 'id', id) if id
    end

    # 楼梯：从本层上到上一层，只建通到上一层的那几部；最上面一层不建（单张平面默认也不建，opts[:stairs_on_top] 可强制）
    going_up = floor[:above_plan] ? stairs_up(plan, floor[:above_plan]) : (opts[:stairs_on_top] ? (plan['stairs'] || []) : [])
    if opts[:include_stairs]
      going_up.each do |s|
        attempt(warnings, "楼梯 #{s['id']}", root.entities) do
          sg = root.entities.add_group
          sg.name = "楼梯 #{s['id']}#{suffix}"
          sg.layer = tags[:stair]
          mark.call(sg, 'stair', s['id'])
          (s['flights'] || []).each do |f|
            (f['steps'] || []).each { |st| prism(sg.entities, st['polygon'], z + st['z0'].to_f, z + st['z1'].to_f, mats[:stair], '踏步') }
          end
          (s['landings'] || []).each { |l| prism(sg.entities, l['polygon'], z + l['z0'].to_f, z + l['z1'].to_f, mats[:stair], '平台') }
          if opts[:include_railings]
            (s['railings'] || []).each { |rl| railing_strip(sg.entities, rl['points'], z, rl['height'].to_f, mats[:railing], '扶手') }
          end
          counters[:stairs] += 1
        end
      end
    end

    if opts[:include_railings]
      (plan['railings'] || []).each do |rl|
        attempt(warnings, "栏杆 #{rl['id']}", root.entities) do
          rg = root.entities.add_group
          rg.name = "栏杆 #{rl['id']}#{suffix}"
          rg.layer = tags[:railing]
          mark.call(rg, 'railing', rl['id'])
          r_style = rl['style'] || opts[:railing_style] || 'picket'
          rg.set_attribute(DICT, 'style', r_style.to_s)
          r_mat = r_style.to_s == 'solid' ? mats[:wall] : mats[:railing]
          counters[:railings] += railing_strip(
            rg.entities,
            rl['points'],
            z,
            rl['height'].to_f,
            r_mat,
            '栏板',
            40.0,
            r_style,
            { glass_mat: mats[:glass], cap_mat: mats[:frame], thickness: rl['thickness'] }
          )
        end
      end
    end

    outline = plan.dig('roof', 'outline')
    # 楼板：底层以上每层一块，挖掉下一层楼梯的洞口及本层挑空区（void）。屋顶层（只有楼梯间 / 机房）由下一层的屋面板承托，不另做。
    # 顶面比房间地面低 1mm，免得两个共面的面闪烁
    if opts[:include_slabs] && !floor[:bottom] && !floor[:roof] && outline
      attempt(warnings, "楼板#{suffix}", root.entities) do
        t = (plan.dig('roof', 'thickness') || 120).to_f
        slab_holes = stair_holes(floor[:below_plan], plan) + void_holes(plan)
        sl = prism(root.entities, outline, z - 1 - t, z - 1, mats[:slab], "楼板#{suffix}", slab_holes)
        if sl
          sl.layer = tags[:slab]
          mark.call(sl, 'slab', nil)
        end
      end
    end

    # 坡屋面：plan.json 里有 roofs 就按算好的坡面建，不再出平屋面板
    if opts[:include_roof] && (plan['roofs'] || []).any?
      attempt(warnings, "坡屋面#{suffix}") { build_pitched_roofs(root, floor, mats, tags, warnings, counters) }
    elsif opts[:include_roof] && outline && (floor[:top] || floor[:below_roof])
      attempt(warnings, "屋面#{suffix}", root.entities) do
        roof = plan['roof']
        t = (roof['thickness'] || 120).to_f
        top = z + storey_h + 1
        rg = prism(root.entities, outline, top, top + t, mats[:slab], "屋面#{suffix}", floor[:below_roof] ? stair_holes(plan, floor[:above_plan]) : [])
        if rg
          rg.layer = tags[:roof]
          mark.call(rg, 'roof', nil)
        end
        (roof['parapets'] || []).each do |pp|
          sx, sy = pp['start']
          ex, ey = pp['end']
          len = Math.hypot(ex - sx, ey - sy)
          next if len < 1
          d = [(ex - sx) / len, (ey - sy) / len]
          n = [-d[1], d[0]]
          pg = wall_box(root.entities, [sx, sy], d, n, 0, len, top + t, top + t + pp['height'].to_f, pp['thickness'].to_f, mats[:wall], "女儿墙#{suffix}")
          next unless pg
          pg.layer = tags[:roof]
          mark.call(pg, 'parapet', nil)
        end
        counters[:roofs] += 1
      end
    end
  end

end
