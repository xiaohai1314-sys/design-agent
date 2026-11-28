# encoding: utf-8
# 室外场地：勒脚基座、散水、室外台阶、无障碍坡道、入口雨篷、装饰壁柱与遮阳翼墙。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  def self.build_site(root, floor, opts, mats, tags, warnings, counters)
    return unless opts[:include_site]
    plan = floor[:plan] || {}
    site = plan['site']
    return if site.nil? || site.empty?
    z = floor[:z].to_f
    suffix = floor[:name] ? " #{floor[:name]}" : ''

    # 1. 局部高差勒脚基座（按每段外轮廓就近的室外标高落底，仅底层建）
    if floor[:bottom] && (site['plinth_segments'] || []).any?
      outline = plan.dig('roof', 'outline')
      attempt(warnings, "场地勒脚#{suffix}", root.entities) do
        pg = root.entities.add_group
        pg.name = "场地勒脚#{suffix}"
        pg.layer = tags[:site]
        pg.set_attribute(DICT, 'kind', 'site')
        pg.set_attribute(DICT, 'subkind', 'plinth')
        cx, cy = outline && outline.length >= 3 ? centroid(outline) : [0.0, 0.0]
        (site['plinth_segments'] || []).each do |seg|
          p0, p1 = seg['start'], seg['end']
          len = Math.hypot(p1[0].to_f - p0[0].to_f, p1[1].to_f - p0[1].to_f)
          next if len < 40.0
          sz0 = z + seg['z0'].to_f
          sz1 = z + (seg['z1'] || 0).to_f
          next if sz1 - sz0 < 10.0
          d = [(p1[0].to_f - p0[0].to_f) / len, (p1[1].to_f - p0[1].to_f) / len]
          n = [-d[1], d[0]]
          mx = (p0[0].to_f + p1[0].to_f) / 2.0
          my = (p0[1].to_f + p1[1].to_f) / 2.0
          sign = (mx - cx) * n[0] + (my - cy) * n[1] >= 0 ? 1.0 : -1.0
          v0, v1 = sign > 0 ? [-200.0, 15.0] : [-15.0, 200.0]
          wall_box_offset(pg.entities, [p0[0].to_f, p0[1].to_f], d, n, 0.0, len, sz0, sz1, v0, v1, mats[:wall_base], '勒脚段')
        end
        site['plinth_built'] = true if pg.entities.length > 0
        counters[:site] += 1 if pg.entities.length > 0
        pg.erase! if pg.entities.length.zero?
      end
    end

    # 2. 室外散水（沿外轮廓外扩，仅底层建）
    if floor[:bottom] && site['apron'] && (plan.dig('roof', 'outline') || []).length >= 3
      outline = plan.dig('roof', 'outline')
      aw = [site['apron']['width'].to_f, 500.0].max
      az = z + site['apron']['z'].to_f
      attempt(warnings, "散水#{suffix}", root.entities) do
        ag = root.entities.add_group
        ag.name = "散水#{suffix}"
        ag.layer = tags[:site]
        ag.set_attribute(DICT, 'kind', 'site')
        ag.set_attribute(DICT, 'subkind', 'apron')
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
          v0, v1 = sign > 0 ? [15.0, aw] : [-aw, -15.0]
          wall_box_offset(ag.entities, [p0[0].to_f, p0[1].to_f], d, n, 0.0, len, az - 60.0, az, v0, v1, mats[:site], '散水段')
        end
        counters[:site] += 1 if ag.entities.length > 0
      end
    end

    # 3. 室外入口台阶（直跑 / 三面回字形 + 缓冲平台 + 两侧垂带矮墙，仅底层建）
    if floor[:bottom]
      (site['steps'] || []).each do |st|
        attempt(warnings, "室外台阶 #{st['id']}", root.entities) do
          sg = root.entities.add_group
          sg.name = "室外台阶 #{st['id']}#{suffix}"
          sg.layer = tags[:site]
          sg.set_attribute(DICT, 'kind', 'site')
          sg.set_attribute(DICT, 'subkind', 'step')
          sg.set_attribute(DICT, 'id', st['id'])
          if st['landing']
            ld = st['landing']
            prism(sg.entities, ld['polygon'], z + ld['z0'].to_f, z + ld['z1'].to_f, mats[:site], '入口平台')
          end
          (st['treads'] || []).each_with_index do |trd, k|
            prism(sg.entities, trd['polygon'], z + trd['z0'].to_f, z + trd['z1'].to_f, mats[:site], "踏步 #{k + 1}")
          end
          (st['cheeks'] || []).each do |ck|
            prism(sg.entities, ck['polygon'], z + ck['z0'].to_f, z + ck['z1'].to_f, mats[:wall_base], '垂带挡墙')
          end
          counters[:site] += 1
        end
      end

      # 4. 室外无障碍坡道（楔形斜坡 + 转角平段 + 100 高防滑挡坎 + 双层扶手）
      (site['ramps'] || []).each do |rm|
        attempt(warnings, "无障碍坡道 #{rm['id']}", root.entities) do
          rg = root.entities.add_group
          rg.name = "无障碍坡道 #{rm['id']}#{suffix}"
          rg.layer = tags[:site]
          rg.set_attribute(DICT, 'kind', 'site')
          rg.set_attribute(DICT, 'subkind', 'ramp')
          rg.set_attribute(DICT, 'id', rm['id'])
          curb_h = [rm['curb_height'].to_f, 80.0].max
          (rm['segments'] || []).each_with_index do |seg, k|
            wedge_prism(rg.entities, seg['start'], seg['end'], seg['width'].to_f, z + seg['z0'].to_f, z + seg['z1'].to_f, z + seg['z_base'].to_f, mats[:site], "斜坡段 #{k + 1}")
            (seg['curbs'] || []).each do |cb|
              ca, cb_pt = cb['start'], cb['end']
              clen = Math.hypot(cb_pt[0].to_f - ca[0].to_f, cb_pt[1].to_f - ca[1].to_f)
              next if clen < 50.0
              # 挡坎沿斜坡两侧斜着升起
              cgrp = rg.entities.add_group
              cgrp.name = '坡道挡坎'
              za = z + seg['z0'].to_f
              zb_top = z + seg['z1'].to_f
              f = cgrp.entities.add_face([pt(ca[0], ca[1], za), pt(cb_pt[0], cb_pt[1], zb_top), pt(cb_pt[0], cb_pt[1], zb_top + curb_h), pt(ca[0], ca[1], za + curb_h)])
              f.pushpull(mm(60.0)) if f
              paint(cgrp, mats[:wall_base])
            end
          end
          (rm['landings'] || []).each do |ld|
            prism(rg.entities, ld['polygon'], z + ld['z0'].to_f, z + ld['z1'].to_f, mats[:site], '坡道休息平台')
          end
          if rm['handrail'] != false
            (rm['railings'] || []).each do |rl|
              railing_strip(rg.entities, rl['points'], z, 850.0, mats[:railing], '无障碍扶手', 36.0, 'picket')
            end
          end
          counters[:site] += 1
        end
      end
    end

    # 5. 入口雨篷 / 外挑遮阳板（各层均可建）
    (site['canopies'] || []).each do |cp|
      attempt(warnings, "雨篷 #{cp['id']}", root.entities) do
        cg = root.entities.add_group
        cg.name = "雨篷 #{cp['id']}#{suffix}"
        cg.layer = tags[:facade]
        cg.set_attribute(DICT, 'kind', 'facade')
        cg.set_attribute(DICT, 'subkind', 'canopy')
        cg.set_attribute(DICT, 'id', cp['id'])
        cz = z + (cp['z'] || 2700).to_f
        ct = [cp['thickness'].to_f, 100.0].max
        fascia = [cp['fascia'].to_f, ct].max
        poly = cp['polygon'] || []
        prism(cg.entities, poly, cz, cz + ct, mats[:trim], '雨篷板')
        if fascia > ct + 10.0 && poly.length >= 3
          poly.each_with_index do |p0, i|
            p1 = poly[(i + 1) % poly.length]
            len = Math.hypot(p1[0].to_f - p0[0].to_f, p1[1].to_f - p0[1].to_f)
            next if len < 50.0
            d = [(p1[0].to_f - p0[0].to_f) / len, (p1[1].to_f - p0[1].to_f) / len]
            n = [-d[1], d[0]]
            wall_box(cg.entities, [p0[0].to_f, p0[1].to_f], d, n, 0.0, len, cz - 20.0, cz + fascia, 60.0, mats[:frame], '雨篷封边')
          end
        end
        counters[:facades] += 1
      end
    end

    # 6. 平面附墙装饰壁柱（pilaster）与竖向遮阳翼墙（fin）
    (site['trims'] || []).each do |tm|
      attempt(warnings, "装饰构件 #{tm['id']}", root.entities) do
        tg = root.entities.add_group
        tg.name = "装饰构件 #{tm['id']}#{suffix}"
        tg.layer = tags[:facade]
        tg.set_attribute(DICT, 'kind', 'facade')
        tg.set_attribute(DICT, 'subkind', tm['kind'] || 'pilaster')
        tg.set_attribute(DICT, 'id', tm['id'])
        tz0 = z + (tm['z0'] || 0).to_f
        tz1 = z + (tm['z1'] || (plan.dig('storey', 'height') || 2800)).to_f
        tmat = tm['kind'] == 'fin' ? mats[:trim] : mats[:wall_base]
        prism(tg.entities, tm['polygon'], tz0, tz1, tmat, tm['kind'] == 'fin' ? '遮阳翼墙' : '装饰壁柱')
        counters[:facades] += 1
      end
    end
  end

  # 构建外立面精细构造（横向腰线 / 挑檐线脚 cornices、室外高差勒脚基座 plinth、首层基座石材贴面 base）
end
