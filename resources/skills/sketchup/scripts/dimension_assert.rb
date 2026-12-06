# encoding: utf-8
# SketchUp 尺寸断言（建模真实度第 1 项）：把任务给定的关键硬数与模型实测比对。
#
# 用法（eval_ruby，路径用正斜杠）：
#
#   load '<技能目录>/scripts/dimension_assert.rb'
#   DesignAgentDimensionAssert.check([
#     { 'id' => 'storey_h', 'label' => '层高', 'expected_mm' => 3000,
#       'source' => { 'kind' => 'group_dim', 'name' => '墙体_南侧_01', 'axis' => 'z' } },
#     { 'id' => 'win_s2_top', 'label' => '南窗窗顶标高', 'expected_mm' => 2700,
#       'source' => { 'kind' => 'group_top_z', 'name' => '窗_南_02' } },
#   ])   # 返回 JSON 字符串
#
# 数据源唯一：期望也可以只给尺寸数据文件，期望从它生成——
#   DesignAgentDimensionAssert.check_source('<工作区>/<项目>/dimension_source.json')
#
# source.kind 支持：
# - group_dim：默认按定义局部包围盒 × 变换三轴缩放测量（斜墙也能测真实长宽）
# - world_bounds：世界坐标轴对齐包围盒（用于测总体外包，斜墙会放大）
# - group_top_z：包围盒顶面 Z（毫米）
# - group_pos：组原点（变换平移）在 axis 上的坐标（毫米，测洞口位置类）
# - edge_length：按名找到的边线真实长度（毫米）
# - object_distance：两个具名物体原点之间的欧氏距离（毫米）
#
# plan.json 数据流已有 plan_verify.py 做数值核对，本脚本补的是自由建模 /
# trace_manifest 流程（无 plan 数据）时的尺寸断言。比对语义与运行时
# src/runtime/tools/modelingAcceptance.ts 的 checkDimensions 一致：
# |实测-期望| <= 容差（缺省 10mm）为 pass，超差 fail，没测到 missing（不算通过）。
# compare 是纯函数（不碰 SketchUp API），可在桩件测试里独立验证。

require 'json'

module DesignAgentDimensionAssert
  DEFAULT_TOLERANCE_MM = 10.0
  INCH_TO_MM = 25.4

  # 纯比对：measured 为 { id => 毫米值 }，expectations 为规格数组。
  def self.compare(measured, expectations, default_tolerance_mm = DEFAULT_TOLERANCE_MM)
    expectations.map do |exp|
      tol = exp['tolerance_mm'] ? exp['tolerance_mm'].to_f : default_tolerance_mm.to_f
      expected = exp['expected_mm'].to_f
      raw = measured[exp['id']]
      if raw.nil?
        { 'id' => exp['id'], 'label' => exp['label'] || exp['id'],
          'expected_mm' => expected, 'measured_mm' => nil, 'deviation_mm' => nil,
          'tolerance_mm' => tol, 'status' => 'missing' }
      else
        deviation = (raw.to_f - expected).round(1)
        { 'id' => exp['id'], 'label' => exp['label'] || exp['id'],
          'expected_mm' => expected, 'measured_mm' => raw.to_f,
          'deviation_mm' => deviation, 'tolerance_mm' => tol,
          'status' => deviation.abs <= tol ? 'pass' : 'fail' }
      end
    end
  end

  # 纯函数：局部包围盒尺寸 × 变换缩放分量 → 毫米。
  # 斜墙必须走这条路径；世界 AABB（bb.width）会把旋转投影混进尺寸。
  def self.local_dim_mm(local_inches, scale, use_world_aabb = false, world_inches = nil)
    if use_world_aabb && !world_inches.nil?
      return world_inches.to_f * INCH_TO_MM
    end
    local_inches.to_f * scale.to_f.abs * INCH_TO_MM
  end

  def self.passed?(results)
    !results.empty? && results.all? { |r| r['status'] == 'pass' }
  end

  # 在活动模型里按名找组/组件（递归，含嵌套组）。
  # 返回 [实体, 累计到世界的变换]：DefineAgentPlanRoot 会逐层嵌套，只取自身
  # transformation 会丢掉祖先的位移/缩放，二层组能错 3000mm。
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

  # Geom::Transformation 没有 xscale/yscale/zscale 方法。
  # to_a 是 16 元素矩阵：前三列基向量 (0,1,2)/(4,5,6)/(8,9,10) 的模长含齐次因子 w。
  # SketchUp 的 scaling(2.0) 把 w 放在 m[15]=0.5，基向量全为 1.0 —— 必须除以 w
  # 才是真实三轴缩放（2.0,2.0,2.0）；w 近零时按 1.0 处理避免除零。
  def self.transformation_scales(transformation)
    m = transformation.to_a
    w = m[15].to_f.abs
    w = 1.0 if w.abs < 1e-12
    [
      Math.sqrt(m[0].to_f**2 + m[1].to_f**2 + m[2].to_f**2) / w,
      Math.sqrt(m[4].to_f**2 + m[5].to_f**2 + m[6].to_f**2) / w,
      Math.sqrt(m[8].to_f**2 + m[9].to_f**2 + m[10].to_f**2) / w
    ]
  end

  # 把定义局部包围盒的 8 个角点变换到世界，再取世界 AABB —— 与 Blender
  # dimension_assert.py 的 object_top_z 口径完全一致。
  def self.world_corners(bounds, world_tr)
    x = [bounds.min.x, bounds.max.x]
    y = [bounds.min.y, bounds.max.y]
    z = [bounds.min.z, bounds.max.z]
    x.product(y, z).map { |px, py, pz| world_tr * Geom::Point3d.new(px, py, pz) }
  end

  # Sketchup::Edge 没有 name 属性：约定把参考边放进同名 Group，取其中最长的一条；
  # 也支持边线自身 get_attribute('DesignAgent','edge_name') 标记。
  # 同样返回 [edge, world_tr] 以保留累计变换。
  def self.find_named_edge(entities, name, parent_tr = nil, found = nil)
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

  # Geom::BoundingBox: width=X / height=Y / depth=Z（与直觉相反）。
  # 独立成纯函数，桩件可用 FakeBounds 打穿「层高误取 height=250mm」的轴序回归。
  def self.bounding_box_dims(bb)
    [bb.width.to_f, bb.height.to_f, bb.depth.to_f]
  end

  # 按 source 规格实测（SketchUp 内部单位为英寸，统一换算成毫米）。
  def self.measure(expectations)
    measured = {}
    model = Sketchup.active_model
    return measured if model.nil?
    expectations.each do |exp|
      src = exp['source'] || {}
      kind = src['kind']
      next unless %w[group_dim world_bounds group_top_z group_pos edge_length object_distance].include?(kind)
      begin
        axis = { 'x' => 0, 'y' => 1, 'z' => 2 }[src['axis'] || 'z'] || 2
        case kind
        when 'group_dim'
          hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          ent, world_tr = hit
          bb = ent.definition.bounds
          scales = transformation_scales(world_tr)
          dims = bounding_box_dims(bb)
          measured[exp['id']] = local_dim_mm(dims[axis], scales[axis])
        when 'world_bounds'
          hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          ent, world_tr = hit
          corners = world_corners(ent.definition.bounds, world_tr)
          dims = [
            corners.map { |p| p.x }.max - corners.map { |p| p.x }.min,
            corners.map { |p| p.y }.max - corners.map { |p| p.y }.min,
            corners.map { |p| p.z }.max - corners.map { |p| p.z }.min
          ]
          measured[exp['id']] = local_dim_mm(0, 1, true, dims[axis])
        when 'group_top_z'
          hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          ent, world_tr = hit
          corners = world_corners(ent.definition.bounds, world_tr)
          measured[exp['id']] = corners.map { |p| p.z }.max.to_f * INCH_TO_MM
        when 'group_pos'
          hit = find_named(model.entities, src['name'].to_s).first
          next if hit.nil?
          _ent, world_tr = hit
          origin = world_tr.origin
          measured[exp['id']] = [origin.x, origin.y, origin.z][axis].to_f * INCH_TO_MM
        when 'edge_length'
          hit = find_named_edge(model.entities, src['name'].to_s).first
          next if hit.nil?
          edge, world_tr = hit
          p0 = edge.start.position.transform(world_tr)
          p1 = edge.end.position.transform(world_tr)
          measured[exp['id']] = p0.distance(p1).to_f * INCH_TO_MM
        when 'object_distance'
          a_hit = find_named(model.entities, src['name'].to_s).first
          b_hit = find_named(model.entities, src['to'].to_s).first
          next if a_hit.nil? || b_hit.nil?
          a = a_hit[1].origin
          b = b_hit[1].origin
          measured[exp['id']] = Math.sqrt((a.x - b.x)**2 + (a.y - b.y)**2 + (a.z - b.z)**2) * INCH_TO_MM
        end
      rescue StandardError
        next
      end
    end
    measured
  end

  # 一站式：实测 + 比对，返回 JSON 字符串（eval_ruby 的返回值通道）。
  def self.check(expectations)
    results = compare(measure(expectations), expectations)
    JSON.generate({
      'schema' => 'design-agent/dimension-assert@1',
      'passed' => passed?(results),
      'results' => results
    })
  end

  # 从尺寸数据文件一站式断言（数据源唯一，精度三缺口第 1 项）：
  # 期望只从 dimension_source.json 的关键尺寸表生成，不再单独维护一份期望表。
  def self.check_source(path)
    load File.expand_path('dimension_source.rb', __dir__) unless defined?(DesignAgentDimensionSource)
    data = DesignAgentDimensionSource.load_source(path)
    check(DesignAgentDimensionSource.expectations_for_assert(data))
  end
end
