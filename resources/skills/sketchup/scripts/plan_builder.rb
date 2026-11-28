# encoding: utf-8
# DesignAgentPlanBuilder —— 读取 plan.json（cad/scripts/plan_extract.py 的产出），在 SketchUp 中生成户型白模：
# 墙体（按门窗洞口拆分为墙段、窗台、过梁，不依赖实体布尔运算）、门扇 / 推拉门 / 窗玻璃、各房间地面与顶棚，
# 楼梯（踏步、平台、扶手）、阳台栏杆、楼板（挖楼梯洞）、坡屋面、室外场地与立面线脚。
#
# 用法（通过 sketchup__eval_ruby 执行）：
#   load 'C:/.../skills/sketchup/scripts/plan_builder.rb'
#   DesignAgentPlanBuilder.build('C:/.../.design-agent/plans/xxx.plan.json', { style: 'modern_minimal' })
#   DesignAgentPlanBuilder.measure   # 读回已生成模型的尺寸，用于和 plan.json 核对
#
# 所有几何都放在名为 DesignAgentPlan_Root 的总组里；重复执行只替换上一次生成的总组，不动用户其他内容。
#
# 这个文件只放常量、材质、主入口和核对；几何、竖向、屋面、楼面、家具、场地、立面在 plan_builder_*.rb 里。

require 'json'

# 子文件用 load 而不是 require：改完某个子文件后再 load 一次入口，全部重新加载；
# require 会缓存第一次的结果，改了不生效
%w[geom vertical roof furniture floor site facade].each do |part|
  load File.join(__dir__, "plan_builder_#{part}.rb")
end

module DesignAgentPlanBuilder
  VERSION = '1.0.0'
  ROOT_NAME = 'DesignAgentPlan_Root'
  DICT = 'design_agent'
  WET_ROOM = /卫生间|卫浴|浴室|洗手间|厕所|厨房|阳台|露台|设备|bath|wc|toilet|kitchen|balcony/i

  PALETTE = {
    wall: [236, 234, 230],
    wall_base: [182, 176, 166],
    trim: [244, 242, 238],
    site: [198, 196, 190],
    floor_dry: [198, 166, 128],
    floor_wet: [214, 212, 206],
    ceiling: [248, 248, 246],
    door: [150, 112, 78],
    frame: [60, 62, 66],
    glass: [188, 214, 226],
    column: [214, 210, 204],
    stair: [206, 204, 200],
    railing: [70, 72, 76],
    slab: [222, 220, 216],
    furniture: [186, 178, 168]
  }.freeze

  def self.mm(v)
    v.to_f / 25.4
  end

  def self.pt(x_mm, y_mm, z_mm = 0)
    Geom::Point3d.new(mm(x_mm), mm(y_mm), mm(z_mm))
  end

  # ---------------------------------------------------------------- 材质

  def self.color_material(model, name, rgb, alpha = nil)
    mat = model.materials[name] || model.materials.add(name)
    mat.color = Sketchup::Color.new(*rgb)
    mat.alpha = alpha if alpha
    mat
  end

  # 有客厅预置包的材质库时沿用其风格贴图（现代极简 / 新中式 / 侘寂原木 / 轻奢），否则用纯色
  def self.build_materials(model, opts, warnings)
    mats = {
      wall: color_material(model, 'DA_Wall', PALETTE[:wall]),
      wall_base: color_material(model, 'DA_Wall_Base', PALETTE[:wall_base]),
      trim: color_material(model, 'DA_Trim', PALETTE[:trim]),
      site: color_material(model, 'DA_Site', PALETTE[:site]),
      floor_dry: color_material(model, 'DA_Floor', PALETTE[:floor_dry]),
      floor_wet: color_material(model, 'DA_FloorTile', PALETTE[:floor_wet]),
      ceiling: color_material(model, 'DA_Ceiling', PALETTE[:ceiling]),
      door: color_material(model, 'DA_Door', PALETTE[:door]),
      frame: color_material(model, 'DA_Frame', PALETTE[:frame]),
      glass: color_material(model, 'DA_Glass', PALETTE[:glass], 0.32),
      column: color_material(model, 'DA_Column', PALETTE[:column]),
      stair: color_material(model, 'DA_Stair', PALETTE[:stair]),
      railing: color_material(model, 'DA_Railing', PALETTE[:railing]),
      slab: color_material(model, 'DA_Slab', PALETTE[:slab]),
      furniture: color_material(model, 'DA_Furniture', PALETTE[:furniture])
    }
    preset_dir = opts[:preset_dir].to_s
    finish = File.join(preset_dir, 'scripts', 'finish.rb')
    return mats if preset_dir.empty? || !File.exist?(finish)

    begin
      load finish
      style = LivingRoomPreset::Finish.normalize_style(opts[:style] || 'modern_minimal')
      styled = LivingRoomPreset::Finish.build_materials(model, preset_dir, style, warnings)
      mats[:wall] = styled[:wall] if styled[:wall]
      mats[:floor_dry] = styled[:floor] if styled[:floor]
      mats[:floor_wet] = styled[:feature_stone] if styled[:feature_stone]
      mats[:ceiling] = styled[:ceiling] if styled[:ceiling]
      mats[:door] = styled[:grille_wood] if styled[:grille_wood]
      mats[:frame] = styled[:metal] if styled[:metal]
      mats[:glass] = styled[:glass] if styled[:glass]
    rescue => e
      warnings << "风格材质加载失败，改用纯色：#{e.message}"
    end
    mats
  end

  def self.paint(group, mat)
    return unless mat
    group.material = mat
    group.entities.grep(Sketchup::Face).each do |f|
      f.material = mat
      f.back_material = mat
    end
  end

  def self.tag(model, name)
    model.layers[name] || model.layers.add(name)
  end

  def self.symbolize(hash)
    out = {}
    (hash || {}).each { |k, v| out[k.to_sym] = v }
    out
  end

  # 逐构件执行：一个构件失败只跳过它自己，错误连同构件名收集进 warnings。
  # 整段建模只有一个 rescue 的话，一根柱子报错就 abort_operation，前面建好的全丢；
  # 用户改一处再跑一轮，每轮还要点一次授权，代价远大于跳过并如实报告。
  # ents 给了时，失败的构件建了一半的组（半截墙、只有外轮廓的地面）一并删掉：留着的话 measure 会读到残缺的构件，
  # plan_verify 报一串尺寸不对，掩盖了真正的原因（这条警告）
  # 快照按 entityID 记，不按对象：to_a 每次返回的包装对象未必是同一个，用数组相减会把整棵 root 都判成「新增」。
  def self.attempt(warnings, label, ents = nil)
    before = nil
    if ents
      before = {}
      ents.each { |x| before[x.entityID] = true }
    end
    yield
  rescue StandardError => e
    ents.to_a.each { |x| x.erase! if x.valid? && !before[x.entityID] } if before
    warnings << "#{label} 建模失败：#{e.class}: #{e.message}"
    nil
  end

  # ---------------------------------------------------------------- 主入口

  # 建一层：墙体（含门窗洞口）、柱、地面 / 顶棚。floor[:z] 是这一层楼面的标高（mm）。
  def self.build(plan_path, raw_opts = {})
    opts = {
      style: 'modern_minimal',
      preset_dir: nil,
      include_floors: true,
      include_ceilings: true,
      include_doors: true,
      include_windows: true,
      # 楼梯 / 栏杆 / 楼板 / 屋面：building.json 默认都建；单张 plan.json 默认只建阳台栏杆（没有上一层，楼梯和屋面多半不需要）
      include_stairs: nil,
      include_railings: true,
      include_slabs: nil,
      include_roof: nil,
      include_facade: true,
      include_site: true,
      stairs_on_top: false,
      # 家具体块：只有室内效果图需要，默认不建；给了 furniture_path 才建
      include_furniture: false,
      furniture_path: nil,
      replace_existing: true,
      export_preview_path: nil,
      output_skp_path: nil
    }.merge(symbolize(raw_opts))

    model = Sketchup.active_model
    raise '未找到活动的 SketchUp 模型文档，请先新建或打开一个模型。' unless model
    plan = JSON.parse(File.read(plan_path.to_s, encoding: 'UTF-8'))
    schema = plan['schema'].to_s
    unless schema.start_with?('design-agent/plan@') || schema.start_with?('design-agent/building@')
      raise "不是 plan.json / building.json（schema=#{plan['schema']}）"
    end

    warnings = []
    floors =
      if schema.start_with?('design-agent/building@')
        (plan['floors'] || []).each_with_index.map do |f, index|
          { level: f['level'], name: f['name'], z: f['elevation'].to_f, bottom: index.zero?, roof: f['kind'] == 'roof', plan: f['plan'] || {} }
        end
      else
        [{ level: nil, name: nil, z: 0.0, bottom: true, plan: plan }]
      end
    raise 'building 文件里没有 floors' if floors.empty?
    multi = schema.start_with?('design-agent/building@')
    opts[:include_stairs] = multi if opts[:include_stairs].nil?
    opts[:include_slabs] = multi if opts[:include_slabs].nil?
    # 单张 plan.json 默认不建屋面；但用户在审核框里画了坡屋顶（roofs）就建——那是人明确给的
    opts[:include_roof] = (multi || (plan['roofs'] || []).any?) if opts[:include_roof].nil?
    opts[:include_furniture] = true if opts[:furniture_path] && !symbolize(raw_opts).key?(:include_furniture)
    furniture_by_floor = load_furniture(opts[:furniture_path], floors, multi, warnings)
    floors.each_with_index do |f, index|
      f[:below_plan] = index.zero? ? nil : floors[index - 1][:plan]
      f[:above_plan] = floors[index + 1] ? floors[index + 1][:plan] : nil
      f[:top] = index == floors.length - 1
      f[:below_roof] = !f[:roof] && floors[index + 1] && floors[index + 1][:roof] ? true : false
    end

    model.start_operation('DesignAgent Plan Build', true)
    begin
      if opts[:replace_existing]
        model.entities.grep(Sketchup::Group).select { |g| g.name == ROOT_NAME }.each { |g| g.erase! if g.valid? }
      end
      mats = build_materials(model, opts, warnings)
      tags = {
        wall: tag(model, 'DA_墙体'),
        open: tag(model, 'DA_门窗'),
        floor: tag(model, 'DA_地面'),
        ceil: tag(model, 'DA_顶棚'),
        column: tag(model, 'DA_柱'),
        stair: tag(model, 'DA_楼梯'),
        railing: tag(model, 'DA_栏杆'),
        slab: tag(model, 'DA_楼板'),
        roof: tag(model, 'DA_屋面'),
        facade: tag(model, 'DA_立面装饰'),
        site: tag(model, 'DA_室外场地'),
        furniture: tag(model, 'DA_家具')
      }

      root = model.entities.add_group
      root.name = ROOT_NAME
      root.set_attribute(DICT, 'plan', plan_path.to_s)
      root.set_attribute(DICT, 'version', VERSION)

      counters = { openings: 0, columns: 0, rooms: [], stairs: 0, railings: 0, roofs: 0, facades: 0, site: 0, furniture: 0 }
      floors.each_with_index do |floor, index|
        label = floor[:name] || (floor[:level] && "第 #{floor[:level]} 层") || '平面'
        attempt(warnings, "楼层 #{label}") { build_floor(root, floor, opts, mats, tags, warnings, counters) }
        attempt(warnings, "楼层 #{label} 竖向构件") { build_vertical(root, floor, opts, mats, tags, warnings, counters) }
        attempt(warnings, "楼层 #{label} 室外场地") { build_site(root, floor, opts, mats, tags, warnings, counters) } if respond_to?(:build_site)
        next unless opts[:include_furniture]
        attempt(warnings, "楼层 #{label} 家具") { build_furniture(root, floor, furniture_by_floor[index], opts, mats, tags, warnings, counters) }
      end
      attempt(warnings, '建筑外立面构造') { build_building_facade(root, plan, floors, opts, mats, tags, warnings, counters) }

      model.commit_operation

      exports = export_views(model, root, opts, warnings)
      bb = root.bounds
      JSON.generate(
        status: warnings.empty? ? 'ok' : 'partial_ok',
        builder: 'plan_builder',
        version: VERSION,
        plan: plan_path.to_s,
        floors: floors.length,
        walls: floors.sum { |f| (f[:plan]['walls'] || []).length },
        openings: counters[:openings],
        columns: counters[:columns],
        stairs: counters[:stairs],
        railings: counters[:railings],
        roofs: counters[:roofs],
        facades: counters[:facades],
        site: counters[:site],
        furniture: counters[:furniture],
        rooms: counters[:rooms],
        bounds_mm: { width: (bb.width * 25.4).round, depth: (bb.height * 25.4).round, height: (bb.depth * 25.4).round },
        preview_out: exports[:preview],
        acceptance_views: exports[:acceptance_views],
        skp_out: exports[:skp],
        warnings: warnings
      )
    rescue => e
      model.abort_operation
      JSON.generate(status: 'error', builder: 'plan_builder', error: "#{e.class}: #{e.message}", warnings: warnings)
    end
  end

  # 一键导出四视角着色验收图（轴测 / 俯视 / 南立面 / 西立面），供视觉模型看图核对穿插、立面开窗与室外场地
  def self.export_acceptance_views(out_dir, width = 1400, height = 900)
    model = Sketchup.active_model
    root = model && model.entities.grep(Sketchup::Group).find { |g| g.name == ROOT_NAME }
    return JSON.generate(status: 'error', error: '模型中没有 DesignAgentPlan_Root，请先执行 build') unless root

    warnings = []
    views = {}
    begin
      dir = out_dir.to_s
      require 'fileutils'
      FileUtils.mkdir_p(dir) unless Dir.exist?(dir)
      view = model.active_view
      # 确保处于着色带边模式，避免白底线框验收失效
      begin
        ro = model.rendering_options
        ro['RenderMode'] = 2 if ro && ro.respond_to?(:[]=)
        ro['EdgeDisplayMode'] = 1 if ro && ro.respond_to?(:[]=)
      rescue => _e
        # 桩件或受限版本忽略
      end
      bb = root.bounds
      center = bb.center
      diag = [bb.diagonal, mm(4000)].max

      shots = [
        [:iso, 'accept_iso.png', Geom::Vector3d.new(-1, -1.2, 0.95), Geom::Vector3d.new(0, 0, 1), true],
        [:top, 'accept_top.png', Geom::Vector3d.new(0, 0, 1), Geom::Vector3d.new(0, 1, 0), false],
        [:south, 'accept_south.png', Geom::Vector3d.new(0, -1, 0), Geom::Vector3d.new(0, 0, 1), false],
        [:west, 'accept_west.png', Geom::Vector3d.new(-1, 0, 0), Geom::Vector3d.new(0, 0, 1), false]
      ]
      shots.each do |key, fname, dir_vec, up_vec, persp|
        eye = center.offset(dir_vec, diag * (persp ? 1.15 : 1.5))
        cam = Sketchup::Camera.new(eye, center, up_vec)
        cam.perspective = persp if cam.respond_to?(:perspective=)
        view.camera = cam
        view.zoom_extents
        fpath = File.join(dir, fname)
        view.write_image(filename: fpath, width: width, height: height, antialias: true)
        views[key] = fpath
      end
      pages = model.pages
      pages.selected_page = pages['DA_轴测'] if pages && pages['DA_轴测']
    rescue => e
      warnings << "导出视觉验收图失败：#{e.message}"
    end
    JSON.generate(status: warnings.empty? ? 'ok' : 'partial_ok', views: views, warnings: warnings)
  end

  def self.export_views(model, root, opts, warnings)
    out = {}
    begin
      view = model.active_view
      bb = root.bounds
      center = bb.center
      eye = center.offset(Geom::Vector3d.new(-1, -1.2, 1.1), bb.diagonal * 1.1)
      view.camera = Sketchup::Camera.new(eye, center, Geom::Vector3d.new(0, 0, 1))
      view.zoom_extents
      pages = model.pages
      %w[DA_轴测 DA_俯视].each { |name| pages.erase(pages[name]) if pages[name] }
      pages.add('DA_轴测')
      top_eye = center.offset(Geom::Vector3d.new(0, 0, 1), bb.diagonal * 1.5)
      view.camera = Sketchup::Camera.new(top_eye, center, Geom::Vector3d.new(0, 1, 0))
      view.camera.perspective = false
      view.zoom_extents
      pages.add('DA_俯视')
      pages.selected_page = pages['DA_轴测']
      if opts[:export_preview_path]
        path = opts[:export_preview_path].to_s
        Dir.mkdir(File.dirname(path)) unless Dir.exist?(File.dirname(path))
        view.write_image(filename: path, width: 1600, height: 1000, antialias: true)
        out[:preview] = path
      end
      if opts[:export_acceptance_dir]
        qa = JSON.parse(export_acceptance_views(opts[:export_acceptance_dir]))
        out[:acceptance_views] = qa['views'] if qa['views']
        warnings.concat(qa['warnings']) if qa['warnings']
      end
      if opts[:output_skp_path]
        path = opts[:output_skp_path].to_s
        model.save_copy(path)
        out[:skp] = path
      end
    rescue => e
      warnings << "导出视图或文件失败：#{e.message}"
    end
    out
  end

  # ---------------------------------------------------------------- 核对用：读回已生成的模型

  # 返回 JSON：每段墙的长 / 厚 / 高、每个洞口的宽 / 窗台 / 高、每个房间地面的实测面积。
  # 由于墙段按洞口拆成了多块，墙长取墙组的属性值，同时给出墙组实际包围盒用于发现缺块。
  def self.measure
    model = Sketchup.active_model
    root = model && model.entities.grep(Sketchup::Group).find { |g| g.name == ROOT_NAME }
    return JSON.generate(status: 'error', error: '模型中没有 DesignAgentPlan_Root，请先执行 build') unless root

    buckets = {}
    root.entities.grep(Sketchup::Group).each do |g|
      kind = g.get_attribute(DICT, 'kind')
      next unless %w[wall window door passage floor column].include?(kind)
      key = g.get_attribute(DICT, 'floor')
      bucket = (buckets[key] ||= { level: key, walls: [], openings: [], rooms: [], columns: [], boxes: [], struct_boxes: [] })
      bucket[:boxes] << g
      bucket[:struct_boxes] << g if %w[wall column].include?(kind)
      case kind
      when 'wall'
        volume = g.entities.grep(Sketchup::Group).sum { |piece| piece.manifold? ? piece.volume : 0 } * (25.4**3) / 1e9
        bucket[:walls] << {
          id: g.get_attribute(DICT, 'id'),
          length: g.get_attribute(DICT, 'length').to_f.round(1),
          thickness: g.get_attribute(DICT, 'thickness').to_f.round(1),
          height: (g.bounds.depth * 25.4).round(1),
          pieces: g.entities.grep(Sketchup::Group).length,
          volume_m3: volume.round(3)
        }
      when 'window', 'door', 'passage'
        bucket[:openings] << {
          id: g.get_attribute(DICT, 'id'),
          type: kind,
          wall: g.get_attribute(DICT, 'wall'),
          width: g.get_attribute(DICT, 'width').to_f.round(1),
          sill: g.get_attribute(DICT, 'sill').to_f.round(1),
          height: g.get_attribute(DICT, 'height').to_f.round(1)
        }
      when 'column'
        bucket[:columns] << {
          id: g.get_attribute(DICT, 'id'),
          width: (g.bounds.width * 25.4).round(1),
          depth: (g.bounds.height * 25.4).round(1),
          height: (g.bounds.depth * 25.4).round(1)
        }
      when 'floor'
        area = g.entities.grep(Sketchup::Face).sum(&:area) * 0.00064516
        bucket[:rooms] << { id: g.get_attribute(DICT, 'id'), name: g.get_attribute(DICT, 'name'), area_m2: area.round(2) }
      end
    end

    roofs = root.entities.grep(Sketchup::Group).select { |g| g.get_attribute(DICT, 'kind') == 'roof' }.map do |g|
      parts = g.entities.grep(Sketchup::Group)
      {
        name: g.get_attribute(DICT, 'name') || g.name,
        floor: g.get_attribute(DICT, 'floor'),
        form: g.get_attribute(DICT, 'form'),
        pitch: g.get_attribute(DICT, 'pitch'),
        panels: parts.count { |p| p.name.start_with?('坡面') },
        gables: parts.count { |p| p.name.start_with?('山墙') },
        bottom_mm: (g.bounds.min.z * 25.4).round,
        top_mm: (g.bounds.max.z * 25.4).round
      }
    end

    bb = root.bounds
    all_struct = buckets.values.flat_map { |b| b[:struct_boxes] }
    env_w = all_struct.empty? ? (bb.width * 25.4).round : ((all_struct.map { |g| g.bounds.max.x }.max - all_struct.map { |g| g.bounds.min.x }.min) * 25.4).round
    env_d = all_struct.empty? ? (bb.height * 25.4).round : ((all_struct.map { |g| g.bounds.max.y }.max - all_struct.map { |g| g.bounds.min.y }.min) * 25.4).round
    result = {
      status: 'ok',
      plan: root.get_attribute(DICT, 'plan'),
      bounds_mm: { width: env_w, depth: env_d, height: (bb.depth * 25.4).round },
      full_bounds_mm: { width: (bb.width * 25.4).round, depth: (bb.height * 25.4).round, height: (bb.depth * 25.4).round }
    }
    if buckets.keys.all? { |k| k.nil? }
      flat = buckets[nil] || { walls: [], openings: [], rooms: [], columns: [] }
      result[:walls] = flat[:walls]
      result[:openings] = flat[:openings]
      result[:rooms] = flat[:rooms]
      result[:columns] = flat[:columns]
    else
      result[:floors] = buckets.map do |_key, b|
        src = b[:struct_boxes].empty? ? b[:boxes] : b[:struct_boxes]
        xs = src.flat_map { |g| [g.bounds.min.x, g.bounds.max.x] }
        ys = src.flat_map { |g| [g.bounds.min.y, g.bounds.max.y] }
        {
          level: b[:level],
          walls: b[:walls],
          openings: b[:openings],
          rooms: b[:rooms],
          columns: b[:columns],
          bounds_mm: xs.empty? ? nil : { width: ((xs.max - xs.min) * 25.4).round, depth: ((ys.max - ys.min) * 25.4).round }
        }
      end
    end
    result[:roofs] = roofs unless roofs.empty?
    JSON.generate(result)
  end
end
