# encoding: utf-8
# SketchUp 几何与空间碰撞体检（P3-2 geometry_lint）：与 Blender geometry_lint
# 同一套判据，共享判读逻辑在纯函数 compare 阶段（不碰 SketchUp API，可桩件单测）。
#
# 用法（eval_ruby，路径用正斜杠）：
#
#   load '<技能目录>/scripts/geometry_lint.rb'
#   DesignAgentGeometryLint.run(
#     'level_top_mm' => { '1' => 0.0, '2' => 2800.0 },
#     'out_json' => '<工作区>/renders/qa/geometry_lint.json'
#   )   # 返回 JSON 字符串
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

  KIND_MAP = {
    'door' => 'door', 'window' => 'window', 'column' => 'column',
    'furniture' => 'furniture', 'step' => 'step', 'stair' => 'stair',
    'wall' => 'wall', 'floor' => 'floor'
  }

  FORBIDDEN_PAIRS = [
    %w[stair wall], %w[stair floor], %w[stair column],
    %w[furniture wall], %w[furniture stair], %w[furniture column],
    %w[column window], %w[column opening]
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
      issues << { 'kind' => 'clash', 'severity' => 'high',
                  'a' => a['id'], 'b' => b['id'], 'pair' => pair,
                  'overlap_mm3' => volume.round(1),
                  'overlap_m3' => (volume / 1e9).round(4) }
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
          area2 = 0.0
          face.each_with_index do |vi, i|
            p0 = points[vi]
            p1 = points[face[(i + 1) % face.length]]
            p2 = points[face[(i + 2) % face.length]]
            ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
            vx, vy, vz = p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]
            area2 += 0.5 * Math.sqrt((uy * vz - uz * vy)**2 +
                                     (uz * vx - ux * vz)**2 + (ux * vy - uy * vx)**2)
          end
          if area2 <= 1e-6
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

  # 组/组件的世界包围盒（毫米）
  def self.box_mm(ent, world_tr)
    bb = ent.local_bounds.transform(world_tr)
    { 'min_x' => bb.min.x * INCH_TO_MM, 'min_y' => bb.min.y * INCH_TO_MM,
      'min_z' => bb.min.z * INCH_TO_MM, 'max_x' => bb.max.x * INCH_TO_MM,
      'max_y' => bb.max.y * INCH_TO_MM, 'max_z' => bb.max.z * INCH_TO_MM }
  end

  # 收集打 da_kind 标签的构件（plan_builder 系列用 set_attribute('DesignAgent','kind',...)）
  def self.collect(root_entities, world_tr = nil, out = [])
    world_tr ||= Geom::Transformation.new
    root_entities.each do |ent|
      next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
      child_tr = world_tr * ent.transformation
      kind = ent.get_attribute('DesignAgent', 'kind')
      level = ent.get_attribute('DesignAgent', 'level')
      if kind
        out << { 'id' => ent.name, 'kind' => KIND_MAP[kind] || kind,
                 'level' => level&.to_s, 'box' => box_mm(ent, child_tr) }
      end
      children = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
      collect(children, child_tr, out)
    end
    out
  end

  # 组实体 → 拓扑记录（毫米）
  def self.mesh_record(ent, world_tr)
    return nil unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
    entities = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
    faces = entities.grep(Sketchup::Face)
    return nil if faces.empty?
    vertex_index = {}
    faces_out = []
    faces.each do |f|
      loop_vertices = f.outer_loop.vertices
      idx = loop_vertices.map do |v|
        pos = v.position.transform(world_tr)
        key = [pos.x, pos.y, pos.z]
        vertex_index[key] ||= vertex_index.length
        vertex_index[key]
      end
      faces_out << idx
    end
    volume = begin
      ent.volume.to_f * INCH_TO_MM**3
    rescue StandardError
      nil
    end
    { 'id' => ent.name, 'faces' => faces_out, 'signed_volume' => volume }
  end

  def self.run(options = {})
    model = Sketchup.active_model
    objects = collect(model.entities)
    meshes = []
    objects.each do |o|
      ent = model.entities.to_a.map { |e| e }.find { |e| e.respond_to?(:name) && e.name == o['id'] }
      record = ent && mesh_record(ent, Geom::Transformation.new)
      meshes << record if record
    end
    floors = (options['level_top_mm'] || {}).map { |lvl, z| { 'level' => lvl, 'top_z' => z.to_f } }
    report = lint(objects: objects, floors: floors, meshes: meshes)
    if options['out_json']
      dir = File.dirname(options['out_json'])
      require 'fileutils'
      FileUtils.mkdir_p(dir)
      File.write(options['out_json'], JSON.pretty_unparse(report))
    end
    JSON.pretty_unparse(report)
  end
end
