p = 'resources/skills/sketchup/scripts/dimension_assert.rb'
s = open(p, encoding='utf-8').read()

old = """  # Geom::Transformation 没有 xscale/yscale/zscale 方法。
  # to_a 是 16 元素矩阵：前三列基向量 (0,1,2)/(4,5,6)/(8,9,10) 的模长即三轴缩放。
  def self.transformation_scales(transformation)
    m = transformation.to_a
    [
      Math.sqrt(m[0].to_f**2 + m[1].to_f**2 + m[2].to_f**2),
      Math.sqrt(m[4].to_f**2 + m[5].to_f**2 + m[6].to_f**2),
      Math.sqrt(m[8].to_f**2 + m[9].to_f**2 + m[10].to_f**2)
    ]
  end
"""
new = """  # Geom::Transformation 没有 xscale/yscale/zscale 方法。
  # to_a 是 16 元素矩阵：前三列基向量 (0,1,2)/(4,5,6)/(8,9,10) 的模长含齐次因子 w。
  # SketchUp 的 scaling(2.0) 把 w 放在 m[15]=0.5，基向量全为 1.0 —— 必须除以 w
  # 才是真实三轴缩放（2.0,2.0,2.0）；w 近零时按 1.0 处理避免除零。
  def self.transformation_scales(transformation)
    m = transformation.to_a
    w = m[15].to_f
    w = 1.0 if w.abs < 1e-12
    [
      Math.sqrt(m[0].to_f**2 + m[1].to_f**2 + m[2].to_f**2) / w,
      Math.sqrt(m[4].to_f**2 + m[5].to_f**2 + m[6].to_f**2) / w,
      Math.sqrt(m[8].to_f**2 + m[9].to_f**2 + m[10].to_f**2) / w
    ]
  end
"""
assert old in s
s = s.replace(old, new)

old = """  # 在活动模型里按名找组/组件（递归，含嵌套组）。
  def self.find_named(entities, name, found = [])
    entities.each do |ent|
      next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
      found << ent if ent.name == name
      find_named(ent.definition.entities, name, found) if ent.is_a?(Sketchup::ComponentInstance)
      find_named(ent.entities, name, found) if ent.is_a?(Sketchup::Group)
    end
    found
  end
"""
new = """  # 在活动模型里按名找组/组件（递归，含嵌套组）。
  # 返回 [实体, 累计到世界的变换]：DefineAgentPlanRoot 会逐层嵌套，只取自身
  # transformation 会丢掉祖先的位移/缩放，二层的组能错 3000mm。
  def self.find_named(entities, name, parent_tr = nil, found = [])
    entities.each do |ent|
      next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
      world_tr = parent_tr ? parent_tr * ent.transformation : ent.transformation
      found << [ent, world_tr] if ent.name == name
      children = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
      find_named(children, name, world_tr, found)
    end
    found
  end

  # 把定义局部包围盒的 8 个角点变换到世界，再取世界 AABB —— 与 Blender
  # dimension_assert.py 的 object_top_z 口径完全一致。
  def self.world_corners(bounds, world_tr)
    x = [bounds.min.x, bounds.max.x]
    y = [bounds.min.y, bounds.max.y]
    z = [bounds.min.z, bounds.max.z]
    x.product(y, z).map { |px, py, pz| world_tr * Geom::Point3d.new(px, py, pz) }
  end
"""
assert old in s
s = s.replace(old, new)

old = """  def self.find_named_edge(entities, name, parent_tr = nil, found = nil)
    found ||= []
    entities.each do |ent|
      if ent.is_a?(Sketchup::Edge)
        marked = begin
          ent.get_attribute('DesignAgent', 'edge_name')
        rescue StandardError
          nil
        end
        found << [ent, parent_tr || Geom::Transformation.new] if marked == name
        next
      end
      next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
      world_tr = parent_tr ? parent_tr * ent.transformation : ent.transformation
      children = ent.is_a?(Sketchup::Group) ? ent.entities : ent.definition.entities
      if ent.name == name
        edge = children.grep(Sketchup::Edge).max_by { |e| e.length.to_f }
        found << [edge, world_tr] if edge
      end
      find_named_edge(children, name, world_tr, found)
    end
    found
  end
"""
assert old in s

replacements = [
    ("""        ent = find_named(model.entities, src['name'].to_s).first
          next if ent.nil?
          # 世界 AABB 会把斜墙投影放大成 L|cosθ|+T|sinθ|，这里取定义局部包围盒，
          # 再乘变换矩阵基向量模长（仅缩放，不含旋转）。
          bb = ent.definition.bounds
          scales = transformation_scales(ent.transformation)
          dims = [bb.width.to_f, bb.depth.to_f, bb.height.to_f]
          measured[exp['id']] = local_dim_mm(dims[axis], scales[axis])""",
     """        hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          ent, world_tr = hit
          # 局部包围盒尺寸 × 累计世界变换的三轴缩放（不含旋转投影）
          bb = ent.definition.bounds
          scales = transformation_scales(world_tr)
          dims = [bb.width.to_f, bb.depth.to_f, bb.height.to_f]
          measured[exp['id']] = local_dim_mm(dims[axis], scales[axis])"""),
    ("""        ent = find_named(model.entities, src['name'].to_s).first
          next if ent.nil?
          bb = ent.bounds
          dims = [bb.width, bb.depth, bb.height]
          measured[exp['id']] = local_dim_mm(0, 1, true, dims[axis])""",
     """        hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          ent, world_tr = hit
          corners = world_corners(ent.definition.bounds, world_tr)
          dims = [
            corners.map { |p| p.x }.max - corners.map { |p| p.x }.min,
            corners.map { |p| p.y }.max - corners.map { |p| p.y }.min,
            corners.map { |p| p.z }.max - corners.map { |p| p.z }.min
          ]
          measured[exp['id']] = local_dim_mm(0, 1, true, dims[axis])"""),
    ("""        ent = find_named(model.entities, src['name'].to_s).first
          next if ent.nil?
          measured[exp['id']] = ent.bounds.max.z.to_f * INCH_TO_MM""",
     """        hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          ent, world_tr = hit
          corners = world_corners(ent.definition.bounds, world_tr)
          measured[exp['id']] = corners.map { |p| p.z }.max.to_f * INCH_TO_MM"""),
    ("""        ent = find_named(model.entities, src['name'].to_s).first
          next if ent.nil?
          origin = ent.transformation.origin
          measured[exp['id']] = [origin.x, origin.y, origin.z][axis].to_f * INCH_TO_MM""",
     """        hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          _ent, world_tr = hit
          origin = world_tr.origin
          measured[exp['id']] = [origin.x, origin.y, origin.z][axis].to_f * INCH_TO_MM"""),
    ("""        edge = find_named_edge(model.entities, src['name'].to_s).first
          next if edge.nil?
          measured[exp['id']] = edge.length.to_f * INCH_TO_MM""",
     """        hit = find_named_edge(model.entities, src['name'].to_s).first
          next if hit.nil?
          edge, world_tr = hit
          p0 = edge.start.position.transform(world_tr)
          p1 = edge.end.position.transform(world_tr)
          measured[exp['id']] = p0.distance(p1).to_f * INCH_TO_MM"""),
    ("""        a_ent = find_named(model.entities, src['name'].to_s).first
          b_ent = find_named(model.entities, src['to'].to_s).first
          next if a_ent.nil? || b_ent.nil?
          a = a_ent.transformation.origin
          b = b_ent.transformation.origin
          measured[exp['id']] = Math.sqrt((a.x - b.x)**2 + (a.y - b.y)**2 + (a.z - b.z)**2) * INCH_TO_MM""",
     """        a_hit = find_named(model.entities, src['name'].to_s).first
          b_hit = find_named(model.entities, src['to'].to_s).first
          next if a_hit.nil? || b_hit.nil?
          a = a_hit[1].origin
          b = b_hit[1].origin
          measured[exp['id']] = Math.sqrt((a.x - b.x)**2 + (a.y - b.y)**2 + (a.z - b.z)**2) * INCH_TO_MM"""),
]
for old, new in replacements:
    assert old in s, old[:60]
    s = s.replace(old, new)

open(p, 'w', newline='\n', encoding='utf-8').write(s)
