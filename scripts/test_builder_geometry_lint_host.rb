# encoding: utf-8
# geometry_lint.rb 真机路径（box_mm / build_levels / collect 窗底）桩件测试：
# 用假 Sketchup / Geom 模块打穿真机收集代码，校验「建错了也看不出来」的数值。
# 跑法：ruby scripts/test_builder_geometry_lint_host.rb

require 'json'

# —— 假 Sketchup/Geom API（官方口径）——
module Geom
  class Point3d
    attr_reader :x, :y, :z
    def initialize(x = 0.0, y = 0.0, z = 0.0)
      @x = x.to_f; @y = y.to_f; @z = z.to_f
    end
    def transform(tr) = tr.transform_point(self)
    def transform!(tr) = tr.transform_point!(self)
  end

  class Transformation
    # 平移 + 等比缩放：m[0..2] 含缩放
    def initialize(tx = 0.0, ty = 0.0, tz = 0.0, scale = 1.0)
      @tx, @ty, @tz, @s = tx.to_f, ty.to_f, tz.to_f, scale.to_f
    end
    def *(other)
      # this * other：先应用 other，再应用 this
      if other.is_a?(Transformation)
        o = other.transform_point(Point3d.new(0, 0, 0))
        Transformation.new(@tx + o.x * @s, @ty + o.y * @s, @tz + o.z * @s, @s * other.scale)
      else
        transform_point(other)
      end
    end
    def scale = @s
    def transform_point(p)
      Point3d.new(p.x * @s + @tx, p.y * @s + @ty, p.z * @s + @tz)
    end
  end

  class BoundingBox
    def initialize(min, max) = (@min, @max = min, max)
    def min = @min
    def max = @max
    # 官方 8 角点
    def corner(i)
      xs = [@min.x, @max.x]; ys = [@min.y, @max.y]; zs = [@min.z, @max.z]
      Point3d.new(xs[i & 1], ys[(i >> 1) & 1], zs[(i >> 2) & 1])
    end
  end
end

module Sketchup
  class Face; end

  class Group
    attr_reader :entities, :transformation
    attr_accessor :name
    def initialize(name: '', bounds: nil, transformation: Geom::Transformation.new, attributes: {})
      @name = name
      @bounds = bounds
      @transformation = transformation
      @attributes = attributes
      @entities = []
    end
    def definition = self
    def bounds
      # 官方口径：Group#bounds 已含自身 transformation（局部定义 × transformation）
      corners = (0..7).map { |i| @bounds.corner(i).transform(@transformation) }
      xs = corners.map(&:x); ys = corners.map(&:y); zs = corners.map(&:z)
      Geom::BoundingBox.new(Geom::Point3d.new(xs.min, ys.min, zs.min), Geom::Point3d.new(xs.max, ys.max, zs.max))
    end
    def get_attribute(dict, key) = @attributes[dict]&.[](key)
    def add_group(g) = (@entities << g; g)
  end

  def self.active_model = (@model ||= Group.new(name: 'Model'))
end

ROOT = File.expand_path('..', __dir__)
load File.join(ROOT, 'resources/skills/sketchup/scripts/geometry_lint.rb')

$passed = 0
$failed = 0

def check(label, actual, expected)
  if actual == expected
    $passed += 1
    puts "  ✅ #{label}"
  else
    $failed += 1
    puts "  ❌ #{label}\n     期望 #{expected.inspect}\n     实际 #{actual.inspect}"
  end
end

INCH = 25.4

puts '=== geometry_lint 真机路径桩件 ==='

# ① box_mm：Group#bounds 已含自身 transformation，child_tr 再乘会位移翻倍/缩放平方。
# 组定义局部 (0,0,0)~(100/25.4, 40/25.4, 280/25.4) 英寸（=280mm 柱），父层世界平移 1m(≈39.37in)：
group_def = Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 0), Geom::Point3d.new(100 / INCH, 40 / INCH, 280 / INCH))
g = Sketchup::Group.new(name: '柱 C1', bounds: group_def)
identity = Geom::Transformation.new
parent_tr = Geom::Transformation.new(39.3701, 0, 0, 1.0)
box = DesignAgentGeometryLint.box_mm(g, parent_tr)
check('box_mm 世界平移一次到位（X min ≈1000mm）', (box['min_x'] / 1000).round(2), 1.0)
check('box_mm Z 跨度不被平方（280mm）', (box['max_z'] - box['min_z']).round(1), 280.0)

# 缩放 2× 的父层：尺寸 ×2 而不是 ×4（child_tr 重复应用会平方）—— Z 280→560mm
scaled_tr = Geom::Transformation.new(0, 0, 0, 2.0)
box2 = DesignAgentGeometryLint.box_mm(g, scaled_tr)
check('box_mm 缩放只应用一次（Z 560mm 而非 1120mm）', (box2['max_z'] - box2['min_z']).round(1), 560.0)
check('box_mm 平移不被平方（X min 2000mm）', (box2['min_x']).round(1), 0.0)

# ② build_levels：柱 id 优先取 'id' 属性（组名带层后缀跨层配得上）、层号数值排序
def col(name, level, x_mm, da_id: nil)
  b = Geom::BoundingBox.new(Geom::Point3d.new(x_mm / INCH, 0, 0), Geom::Point3d.new((x_mm + 400) / INCH, 400 / INCH, 2800 / INCH))
  g = Sketchup::Group.new(name: name, bounds: b)
  g.instance_variable_get(:@attributes)['design_agent'] = { 'id' => da_id || name } if da_id
  { 'id' => name, 'kind' => 'column', 'level' => level, 'da_id' => da_id || name,
    'box' => { 'min_x' => x_mm, 'min_y' => 0.0, 'min_z' => 0.0,
               'max_x' => x_mm + 400, 'max_y' => 400.0, 'max_z' => 2800.0 },
    'min_z' => 0.0 }
end

levels = DesignAgentGeometryLint.build_levels([
  col('柱 C1_L10', '10', 1000.0, da_id: 'C1'),
  col('柱 C1_L2', '2', 1000.0, da_id: 'C1'),
  col('柱 C1_L1', '1', 1000.0, da_id: 'C1'),
])
check('build_levels 层号数值排序 1->2->10', levels.map { |l| l['level'] }, %w[1 2 10])
c2 = levels[1]['columns']['C1']
c10 = levels[2]['columns']['C1']
check('柱跨层按 id 属性配对成功', !c2.nil? && !c10.nil?, true)
vert = DesignAgentGeometryLint.check_vertical_alignment(levels)
check('同 id 柱零偏移不告警', vert.count { |i| i['kind'] == 'column_offset' }, 0)

# 组名带后缀且无 id 属性：id 回退组名（配不上但不崩）
levels_names = DesignAgentGeometryLint.build_levels([
  col('柱 C1_L10', '10', 1000.0),
  col('柱 C1_L2', '2', 1000.0),
  col('柱 C1_L1', '1', 1000.0),
])
check('无 id 属性时不崩（按组名键）', !levels_names[0]['columns'].nil?, true)

# ③ collect 窗底核对：'sill' 属性毫米、实测 = 世界 min_z − 地坪
# 窗组：定义局部 (0,0,900/25.4)~(900/25.4, 40/25.4, 2400/25.4)，父层平移 0
win_def = Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 900 / INCH), Geom::Point3d.new(900 / INCH, 40 / INCH, 2400 / INCH))
win = Sketchup::Group.new(name: '窗 W1', bounds: win_def)
win.instance_variable_get(:@attributes)['design_agent'] = {
  'kind' => 'window', 'floor' => '1', 'id' => 'W1', 'sill' => 900.0
}
root = Sketchup::Group.new(name: 'DesignAgentPlan_Root', bounds: Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 0), Geom::Point3d.new(1, 1, 1)))
root.add_group(win)

objects = []
windows = []
DesignAgentGeometryLint.collect([root], nil, objects, windows, { '1' => 0.0 })
check('窗底声明是毫米不再放大 25.4 倍', windows[0]['declared_sill_mm'], 900.0)
check('实测窗台 = 世界 min_z − 地坪（900mm）', windows[0]['measured_sill_mm'].round(1), 900.0)
issues = DesignAgentGeometryLint.check_window_sills(windows)
check('窗台正确不误报', issues.length, 0)

# 窗台装错位置（min_z=1500mm vs 声明 900）：报 medium
bad_def = Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 1500 / INCH), Geom::Point3d.new(900 / INCH, 40 / INCH, 3000 / INCH))
bad = Sketchup::Group.new(name: '窗 W2', bounds: bad_def)
bad.instance_variable_get(:@attributes)['design_agent'] = {
  'kind' => 'window', 'floor' => '1', 'id' => 'W2', 'sill' => 900.0
}
root2 = Sketchup::Group.new(name: 'Root2', bounds: Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 0), Geom::Point3d.new(1, 1, 1)))
root2.add_group(bad)
objs2 = []
wins2 = []
DesignAgentGeometryLint.collect([root2], nil, objs2, wins2, { '1' => 0.0 })
sill_issues = DesignAgentGeometryLint.check_window_sills(wins2)
check('错位窗台报 medium window_sill', sill_issues.length, 1)
check('偏移量 600mm', sill_issues[0]['delta_mm'], 600.0)

# ④ 跨专业构件收集：beam / duct 进入 lint 并随报告导出 components
beam_def = Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 2400 / INCH), Geom::Point3d.new(6000 / INCH, 300 / INCH, 2900 / INCH))
duct_def = Geom::BoundingBox.new(Geom::Point3d.new(1000 / INCH, 100 / INCH, 2500 / INCH), Geom::Point3d.new(3000 / INCH, 400 / INCH, 2800 / INCH))
mep_root = Sketchup::Group.new(name: 'MepRoot', bounds: Geom::BoundingBox.new(Geom::Point3d.new(0, 0, 0), Geom::Point3d.new(1, 1, 1)))
beam = Sketchup::Group.new(name: 'B-101', bounds: beam_def)
beam.instance_variable_get(:@attributes)['design_agent'] = { 'kind' => 'beam', 'floor' => '1F', 'id' => 'B-101' }
duct = Sketchup::Group.new(name: 'D-201', bounds: duct_def)
duct.instance_variable_get(:@attributes)['design_agent'] = { 'kind' => 'duct', 'floor' => '1F', 'id' => 'D-201' }
mep_root.add_group(beam)
mep_root.add_group(duct)
Sketchup.instance_variable_set(:@model, mep_root)
mep_report = JSON.parse(DesignAgentGeometryLint.run({}))
check('跨专业构件进入 lint 报告', mep_report['issues'].any? { |i| i['kind'] == 'clash' && i['pair'] == 'beam/duct' }, true)
check('报告导出 components 供 clash_check 复检', mep_report['components'].length, 2)
check('构件自动补 discipline', mep_report['components'].map { |o| o['discipline'] }.sort, %w[hvac structure])

puts "\n通过 #{$passed}，失败 #{$failed}"
exit($failed.zero? ? 0 : 1)
