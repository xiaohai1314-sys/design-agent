# encoding: utf-8
# SketchUp 几何与空间碰撞体检（P3-2 geometry_lint）：与 Blender geometry_lint
# 同一套判据，共享判读逻辑在纯函数 compare 阶段（不碰 SketchUp API，可桩件单测）。
#
# 用法（eval_ruby，路径用正斜杠）：
#
#   load '<技能目录>/scripts/geometry_lint.rb'
#   DesignAgentGeometryLint.run(
#     'level_top_mm' => { '1' => 0.0, '2' => 2800.0 },
#     'out_json' => '<工作区>/geometry/geometry_lint.json'
#   )   # 返回 JSON 字符串；out_json 建议写到 modelingGateTool 读取的 geometry/geometry_lint.json
#
# 判据（毫米口径，与 geometry_lint_core.py 一致）：
# 1. 悬空：门/柱/家具/台阶 min_z 与所在层地坪差 >5mm 报 floating；
# 2. 穿插：楼梯×墙/楼板/柱、家具×墙、柱×窗 等非法配对 AABB 重叠体积 >1mm³；
# 3. 拓扑/法线：组内面片零面积、重合面（Z-fighting）、共享边两侧
#    edge.reversed_in?(face) 同值（局部翻转）、manifold? 且 volume<=0（整体反转）；
# 4. 多层对齐：相邻层同 id 柱中心偏移 >20mm 告警。

require 'json'

module DesignAgentGeometryLint
  SUPPORT_TOL_MM = 5.0
  ALIGN_TOL_MM = 20.0
  MIN_CLASH_VOLUME_MM3 = 1.0

  FORBIDDEN_PAIRS = [
    %w[stair wall], %w[stair floor], %w[stair column],
    %w[furniture wall], %w[furniture stair], %w[furniture column],
    %w[column window], %w[column opening],
    %w[beam duct], %w[opening pipe]
  ].map { |p| p.sort.join('/') }

  INCH_TO_MM = 25.4

  # —— 纯函数判读（桩件测试目标） ——

  def self.aabb_overlap_volume_mm3(a, b)
    dx = [a['max_x'], b['max_x']].min - [a['min_x'], b['min_x']].max
    dy = [a['max_y'], b['max_y']].min - [a['min_y'], b['min_y']].max
    dz = [a['max_z'], b['max_z']].min - [a['min_z'], b['min_z']].max
    return 0.0 if dx <= 0 || dy <= 0 || dz <= 0
    dx * dy * dz
  end

  def self.check_clash(objects, forbidden_pairs = FORBIDDEN_PAIRS,
                       min_volume_mm3 = MIN_CLASH_VOLUME_MM3)
    issues = []
    objects.combination(2).each do |a, b|
      pair = [a['kind'], b['kind']].sort.join('/')
      next unless forbidden_pairs.include?(pair)
      next if a['box'].nil? || b['box'].nil?
      volume = aabb_overlap_volume_mm3(a['box'], b['box'])
      next unless volume > min_volume_mm3
      box_a = a['box']
      box_b = b['box']
      overlap_box = {
        'min_x' => [box_a['min_x'], box_b['min_x']].max,
        'min_y' => [box_a['min_y'], box_b['min_y']].max,
        'min_z' => [box_a['min_z'], box_b['min_z']].max,
        'max_x' => [box_a['max_x'], box_b['max_x']].min,
        'max_y' => [box_a['max_y'], box_b['max_y']].min,
        'max_z' => [box_a['max_z'], box_b['max_z']].min
      }
      cx = (overlap_box['min_x'] + overlap_box['max_x']) / 2.0
      cy = (overlap_box['min_y'] + overlap_box['max_y']) / 2.0
      cz = (overlap_box['min_z'] + overlap_box['max_z']) / 2.0
      level = a['level'] || b['level'] || '未标注楼层'
      level = "#{a['level']}/#{b['level']}" if a['level'] && b['level'] && a['level'] != b['level']
      issues << { 'kind' => 'clash', 'severity' => 'high',
                  'a' => a['id'], 'b' => b['id'], 'pair' => pair,
                  'level' => level,
                  'overlap_mm3' => volume.round(1),
                  'overlap_m3' => (volume / 1e9).round(4),
                  'location' => {
                    'x' => cx.round(1), 'y' => cy.round(1), 'z' => cz.round(1),
                    'bbox' => overlap_box.transform_values { |v| v.round(1) }
                  },
                  'view' => {
                    'level' => level,
                    'center' => [cx.round(1), cy.round(1), cz.round(1)],
                    'bounds' => overlap_box.transform_values { |v| v.round(1) },
                    'label' => "#{level} #{a['kind']} #{a['id']} × #{b['kind']} #{b['id']} @ (#{cx.round}, #{cy.round}, #{cz.round})"
                  } }
    end
    issues
  end

  def self.check_support(objects, floors, tol_mm = SUPPORT_TOL_MM, ground_z = 0.0)
    return [] if floors.nil? || floors.empty?
    tops = {}
    floors.each { |f| tops[f['level'].to_s] = f['top_z'].to_f if f['top_z'] }
    supported = %w[door column furniture step]
    issues = []
    objects.each do |obj|
      next unless supported.include?(obj['kind'])
      min_z = obj['min_z']
      next if min_z.nil?
      level = obj['level']&.to_s
      if level && tops.key?(level)
        delta = (min_z.to_f - tops[level]).abs
      else
        candidates = tops.values + [ground_z]
        delta = candidates.map { |z| (min_z.to_f - z).abs }.min
      end
      next unless delta > tol_mm
      issues << { 'kind' => 'floating', 'severity' => 'high', 'id' => obj['id'],
                  'obj_kind' => obj['kind'], 'min_z' => min_z.to_f,
                  'delta_mm' => delta.round(1), 'tolerance_mm' => tol_mm }
    end
    issues
  end

  # 拓扑/法线：meshes 为宿主收集好的记录（毫米）
  # {id, points: [[x,y,z],...], faces: [[v0,v1,...]], signed_volume: float}
  def self.check_topology(meshes)
    issues = []
    (meshes || []).each do |mesh|
      mid = mesh['id']
      faces = mesh['faces'] || []
      points = mesh['points']
      seen = {}
      edge_faces = Hash.new { |h, k| h[k] = [] }
      faces.each_with_index do |face, fi|
        vs = face.sort
        next if vs.length < 3
        if seen.key?(vs)
          issues << { 'kind' => 'duplicate_face', 'severity' => 'medium',
                      'id' => mid, 'faces' => [seen[vs], fi] }
        end
        seen[vs] = fi
        if points
          # 固定锚点叉积向量和：相邻三点对折返的多边形会漏检，锚点法不漏
          p0 = points[face[0]]
          sx = sy = sz = 0.0
          (1...(face.length - 1)).each do |i|
            p1 = points[face[i]]
            p2 = points[face[i + 1]]
            ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
            vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
            sx += uy * vz - uz * vy
            sy += uz * vx - ux * vz
            sz += ux * vy - uy * vx
          end
          if 0.5 * Math.sqrt(sx * sx + sy * sy + sz * sz) <= 1e-6
            issues << { 'kind' => 'degenerate_face', 'severity' => 'medium',
                        'id' => mid, 'face' => fi }
          end
        end
        face.each_with_index do |v, i|
          w = face[(i + 1) % face.length]
          key = [v, w].sort
          edge_faces[key] << [fi, v < w ? 1 : -1]
        end
      end
      edge_faces.each do |(_va, _vb), entries|
        if entries.length > 2
          issues << { 'kind' => 'non_manifold_edge', 'severity' => 'medium',
                      'id' => mid, 'face_count' => entries.length }
        elsif entries.length == 2 && entries[0][1] == entries[1][1]
          # 相邻两面沿共享边同向遍历 → 局部法线翻转
          issues << { 'kind' => 'flipped_normal', 'severity' => 'high', 'id' => mid,
                      'faces' => [entries[0][0], entries[1][0]] }
        end
      end
      volume = mesh['signed_volume']
      if volume && volume.to_f <= 0.0
        issues << { 'kind' => 'inverted_shell', 'severity' => 'high',
                    'id' => mid, 'signed_volume' => volume.to_f.round(3) }
      end
    end
    issues
  end

  # 窗底核对：实测 sill 与声明 sill 偏差 >tol_mm 报 medium（与 geometry_lint_core.py 同口径）
  def self.check_window_sills(windows, tol_mm = SUPPORT_TOL_MM)
    issues = []
    (windows || []).each do |w|
      declared = w['declared_sill_mm']
      measured = w['measured_sill_mm']
      next if declared.nil? || measured.nil?
      delta = (measured.to_f - declared.to_f).abs
      next unless delta > tol_mm
      issues << { 'kind' => 'window_sill', 'severity' => 'medium', 'id' => w['id'],
                  'declared_sill_mm' => declared.to_f, 'measured_sill_mm' => measured.to_f,
                  'delta_mm' => delta.round(1), 'tolerance_mm' => tol_mm }
    end
    issues
  end

  def self.check_vertical_alignment(levels, tol_mm = ALIGN_TOL_MM)
    issues = []
    levels.each_cons(2) do |below, above|
      pair = "#{below['level']}->#{above['level']}"
      cb, ca = below['outline_centroid'], above['outline_centroid']
      if cb && ca
        shift = Math.sqrt((ca[0] - cb[0])**2 + (ca[1] - cb[1])**2)
        if shift > tol_mm
          issues << { 'kind' => 'outline_shift', 'severity' => 'medium',
                      'levels' => pair, 'shift_mm' => shift.round(1),
                      'tolerance_mm' => tol_mm }
        end
      end
      cols_b = below['columns'] || {}
      (above['columns'] || {}).each do |cid, pos|
        base = cols_b[cid]
        next if base.nil?
        offset = Math.sqrt((pos[0] - base[0])**2 + (pos[1] - base[1])**2)
        next unless offset > tol_mm
        issues << { 'kind' => 'column_offset', 'severity' => 'medium',
                    'levels' => pair, 'column' => cid,
                    'offset_mm' => offset.round(1), 'tolerance_mm' => tol_mm }
      end
    end
    issues
  end

  def self.lint(objects:, floors: [], meshes: [], levels: [])
    issues = []
    issues += check_clash(objects)
    issues += check_support(objects, floors)
    issues += check_topology(meshes)
    issues += check_vertical_alignment(levels)
    {
      'schema' => 'design-agent/geometry-lint@1',
      'passed' => issues.none? { |i| i['severity'] == 'high' },
      'issue_count' => issues.length,
      'high_count' => issues.count { |i| i['severity'] == 'high' },
      'issues' => issues
    }
  end

  # —— SketchUp 场景收集（真机路径） ——

  # 与 plan_builder 系列一致的属性字典名（plan_builder.rb: DICT = 'design_agent'）
  ATTR_DICT = 'design_agent'

  # kind 属性值 → lint 类别；台阶是 kind='site' + subkind='step'（plan_builder_site.rb）
  KIND_BY_ATTR = {
    'wall' => 'wall', 'floor' => 'floor', 'ceiling' => 'floor',
    'column' => 'column', 'roof' => 'floor',
    'door' => 'door', 'window' => 'window', 'passage' => 'door',
    'furniture' => 'furniture', 'site' => nil, 'stair' => 'stair',
    'beam' => 'beam', 'duct' => 'duct', 'pipe' => 'pipe', 'opening' => 'opening'
  }.freeze

  DISCIPLINE_BY_KIND = {
    'beam' => 'structure', 'duct' => 'hvac', 'pipe' => 'plumbing', 'opening' => 'architecture'
  }.freeze
  MEP_KINDS = %w[beam duct pipe opening].freeze

  # Geom::BoundingBox 没有 #transform（官方 API）：对 8 个角点逐个变换再取世界 AABB。
  # Group 和 ComponentInstance 统一取 definition.bounds（局部系）——Group#bounds
  # 已含自身 transformation，再乘 child_tr 会把位移翻倍、缩放平方（与 dimension_assert
  # 的 group_dim 路径同口径）。
  def self.box_mm(ent, world_tr)
    bb = ent.definition.bounds
    corners = (0..7).map { |i| bb.corner(i).transform(world_tr) }
    xs = corners.map(&:x)
    ys = corners.map(&:y)
    zs = corners.map(&:z)
    { 'min_x' => xs.min * INCH_TO_MM, 'min_y' => ys.min * INCH_TO_MM,
      'min_z' => zs.min * INCH_TO_MM, 'max_x' => xs.max * INCH_TO_MM,
      'max_y' => ys.max * INCH_TO_MM, 'max_z' => zs.max * INCH_TO_MM }
  end

  # 收集打 kind 标签的构件（plan_builder 系列 set_attribute('design_agent', 'kind', ...)）。
  # 层号键是 'floor'（plan_builder_floor.rb:282）；台阶是 kind='site'+subkind='step'。
  # level_top_mm：{层号: 地坪顶毫米}，供窗底核对（'sill' 属性是毫米，plan.json 口径）。
  def self.collect(root_entities, world_tr = nil, out = [], windows = [], level_top_mm = {})
    world_tr ||= Geom::Transformation.new
    root_entities.each do |ent|
      next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
      child_tr = world_tr * ent.transformation
      kind = ent.get_attribute(ATTR_DICT, 'kind')
      subkind = ent.get_attribute(ATTR_DICT, 'subkind')
      floor = ent.get_attribute(ATTR_DICT, 'floor')
      lint_kind = subkind == 'step' ? 'step' : (KIND_BY_ATTR[kind] if kind)
      box = nil
      if lint_kind || kind == 'window'
        box = box_mm(ent, child_tr)
      end
      if lint_kind
        out << { 'id' => ent.name, 'kind' => lint_kind, 'level' => floor&.to_s,
                 'da_id' => ent.get_attribute(ATTR_DICT, 'id'),
                 'discipline' => ent.get_attribute(ATTR_DICT, 'discipline') || DISCIPLINE_BY_KIND[lint_kind] || '',
                 'box' => box, 'min_z' => box['min_z'] }
      end
      # 窗底核对：'sill' 属性是毫米（plan_builder_floor.rb:292 sill = o['sill'].to_f，
      # plan.json 口径）；实测窗台底 = 窗组世界包围盒 min_z − 所在层地坪。
      # 窗组无平移（og = root.entities.add_group），不能用 transformation.translation.z。
      sill = ent.get_attribute(ATTR_DICT, 'sill')
      if kind == 'window' && sill && floor && box
        floor_top = level_top_mm[floor.to_s]
        if floor_top
          windows << { 'id' => ent.get_attribute(ATTR_DICT, 'id') || ent.name,
                       'declared_sill_mm' => sill.to_f,
                       'measured_sill_mm' => box['min_z'] - floor_top.to_f }
        end
      end
      children = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
      collect(children, child_tr, out, windows, level_top_mm)
    end
    out
  end

  # 组实体 → 拓扑记录（毫米）：points 供退化面检测；仅 manifold? 组用 volume
  # 判整体反转——非流形/单面组（玻璃、单面楼板）volume 官方返回 -1.0，会全部误报。
  def self.mesh_record(ent, world_tr)
    return nil unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
    entities = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
    faces = entities.grep(Sketchup::Face)
    return nil if faces.empty?
    vertex_index = {}
    points = []
    faces_out = []
    faces.each do |f|
      loop_vertices = f.outer_loop.vertices
      idx = loop_vertices.map do |v|
        pos = v.position.transform(world_tr)
        key = [pos.x, pos.y, pos.z]
        unless vertex_index.key?(key)
          vertex_index[key] = points.length
          points << [pos.x * INCH_TO_MM, pos.y * INCH_TO_MM, pos.z * INCH_TO_MM]
        end
        vertex_index[key]
      end
      faces_out << idx
    end
    signed_volume = nil
    # 非流形/单面组（玻璃、单面楼板）官方 volume 返回 -1.0：不判（nil 跳过体积检查），
    # 但 manifold? 时无论 volume 正负都送检——反壳 volume<=0 才能检出 inverted_shell。
    if ent.is_a?(Sketchup::Group) && ent.manifold?
      signed_volume = ent.volume.to_f * INCH_TO_MM**3
    end
    { 'id' => ent.name, 'points' => points, 'faces' => faces_out,
      'signed_volume' => signed_volume }
  end

  def self.run(options = {})
    model = Sketchup.active_model
    # 所有几何都在 DesignAgentPlan_Root 总组里；从 model.entities 递归能覆盖嵌套组，
    # world_tr 累计祖先变换，嵌套二层组坐标才不会错 3000mm。
    # transform_keys(&:to_s)：兼容整数层号键 { 1 => 0.0 }
    level_top_mm = (options['level_top_mm'] || {}).transform_keys(&:to_s).transform_values(&:to_f)
    windows = []
    objects = collect(model.entities, nil, [], windows, level_top_mm)
    meshes = []
    collect_mesh_groups(model.entities, Geom::Transformation.new, meshes)
    floors = level_top_mm.map { |lvl, z| { 'level' => lvl, 'top_z' => z } }
    # 多层对齐：按 floor 键聚合柱位与外轮廓角点
    levels = build_levels(objects)
    report = lint(objects: objects, floors: floors, meshes: meshes, levels: levels)
    if objects.any? { |o| MEP_KINDS.include?(o['kind']) }
      report['components'] = objects
    end
    report['issues'] += check_window_sills(windows)
    report['issue_count'] = report['issues'].length
    report['high_count'] = report['issues'].count { |i| i['severity'] == 'high' }
    report['passed'] = report['high_count'].zero?
    if options['out_json']
      dir = File.dirname(options['out_json'])
      require 'fileutils'
      FileUtils.mkdir_p(dir)
      File.write(options['out_json'], JSON.pretty_unparse(report))
    end
    JSON.pretty_unparse(report)
  end

  # 递归收集有面的组/组件实体做拓扑体检（带累计变换）
  def self.collect_mesh_groups(entities, world_tr, out)
    entities.each do |ent|
      next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
      child_tr = world_tr * ent.transformation
      record = mesh_record(ent, child_tr)
      out << record if record
      children = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
      collect_mesh_groups(children, child_tr, out)
    end
    out
  end

  # 相邻层柱位/外轮廓重心：柱取包围盒中心（id 优先取 'id' 属性——组名带层后缀
  # 跨层配不上），轮廓取墙类构件角点平均；层号按数值排序（字典序 1,10,2 配错层）
  def self.build_levels(objects)
    columns = Hash.new { |h, k| h[k] = {} }
    outline = Hash.new { |h, k| h[k] = [] }
    objects.each do |o|
      level = o['level']
      next if level.nil?
      box = o['box']
      if o['kind'] == 'column'
        da_id = o['da_id'] || o['id']
        columns[level][da_id] = [(box['min_x'] + box['max_x']) / 2.0,
                                 (box['min_y'] + box['max_y']) / 2.0]
      elsif o['kind'] == 'wall'
        outline[level] << [box['min_x'], box['min_y']] << [box['max_x'], box['max_y']]
      end
    end
    sorted_levels = (columns.keys | outline.keys).sort_by { |lv|
      v = lv.to_s
      begin
        [0, Float(v)]
      rescue ArgumentError
        [1, v]
      end
    }
    sorted_levels.map do |level|
      pts = outline[level]
      centroid = pts.empty? ? nil : [pts.sum { |p| p[0] } / pts.length, pts.sum { |p| p[1] } / pts.length]
      { 'level' => level, 'outline_centroid' => centroid, 'columns' => columns[level] }
    end
  end
end
