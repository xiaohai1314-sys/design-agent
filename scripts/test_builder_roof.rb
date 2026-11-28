# encoding: utf-8
# 用假的 SketchUp API 跑 plan_builder 的坡屋面，验证组的层级、板厚和标高。
module Geom
  class Point3d
    attr_reader :x, :y, :z
    def initialize(x, y, z = 0.0)
      @x, @y, @z = x.to_f, y.to_f, z.to_f
    end
  end
end

module Sketchup
  class Color
    def initialize(*args); @args = args; end
  end

  @@seq = 0
  def self.next_id
    @@seq += 1
  end

  class Vertex
    attr_reader :position
    def initialize(point)
      @position = point
    end
  end

  class Face
    attr_accessor :normal, :material, :back_material
    attr_reader :points, :extrusion, :entityID
    def initialize(points)
      @points = points
      @normal = Geom::Point3d.new(0, 0, 1)
      @entityID = Sketchup.next_id
    end
    # 山墙靠 face.vertices[0].position 判断法向朝里朝外，缺了这个方法会抛异常、整块山墙被回滚
    def vertices
      @points.map { |p| Vertex.new(p) }
    end
    def reverse!
      @normal = Geom::Point3d.new(0, 0, -1)
      self
    end
    def pushpull(dist)
      @extrusion = dist
      self
    end
    def valid?; true; end
    def erase!; @erased = true; end
  end

  class Entities
    include Enumerable
    attr_reader :items
    def initialize; @items = []; end
    def each(&block); @items.each(&block); end
    def add_face(points); f = Face.new(points); @items << f; f; end
    def add_group; g = Group.new; @items << g; g; end
  end

  class Group
    attr_accessor :name, :layer, :material
    attr_reader :entities, :attributes, :entityID
    def initialize
      @entities = Entities.new
      @attributes = {}
      @entityID = Sketchup.next_id
    end
    def set_attribute(dict, key, value); @attributes[[dict, key]] = value; end
    def valid?; true; end
    def erase!; @erased = true; end
  end
end

load File.expand_path('../resources/skills/sketchup/scripts/plan_builder.rb', __dir__)

B = DesignAgentPlanBuilder
MM = 25.4
$pass = 0
$fail = []

def round(v)
  v.round(1)
end

def check(name, got, want, tol = 0.5)
  ok = want.is_a?(Numeric) && got.is_a?(Numeric) ? (got - want).abs <= tol : got == want
  ok ? $pass += 1 : $fail << "#{name}：得到 #{got.inspect}，期望 #{want.inspect}"
end

block = {
  'name' => '主楼',
  'faces' => [
    [[0.0, 0.0, 0.0], [4000.0, 0.0, 0.0], [4000.0, 6000.0, 3464.1], [0.0, 6000.0, 3464.1]],
    [[4000.0, 0.0, 0.0], [8000.0, 0.0, 0.0], [8000.0, 6000.0, 3464.1], [4000.0, 6000.0, 3464.1]]
  ],
  'gables' => [
    [[0.0, 0.0, 0.0], [0.0, 6000.0, 3464.1], [0.0, 6000.0, 0.0]]
  ]
}
floor = { z: 3000.0, name: '二层', plan: { 'storey' => { 'height' => 2800 }, 'roofs' => [block] } }

root = Sketchup::Group.new
mats = { slab: Object.new, wall: Object.new }
tags = { roof: Object.new }
warnings = []
counters = { roofs: 0 }

B.build_pitched_roofs(root, floor, mats, tags, warnings, counters)

roof_groups = root.entities.items.grep(Sketchup::Group)
check('建出 1 组坡屋面', roof_groups.length, 1)
check('没有警告', warnings, [])
check('计数 1', counters[:roofs], 1)

rg = roof_groups.first
check('组名带层名', rg.name, '坡屋面 主楼 二层')
check('放在屋面图层', rg.layer, tags[:roof])
check('属性 kind', rg.attributes[['design_agent', 'kind']], 'roof')

parts = rg.entities.items.grep(Sketchup::Group)
check('2 块坡面 + 1 面山墙', parts.length, 3)
check('部件名', parts.map(&:name), ['坡面 1', '坡面 2', '山墙 1'])

slab = parts[0]
faces = slab.entities.items.grep(Sketchup::Face)
check('一块坡面 = 顶面 + 底面 + 4 个侧面', faces.length, 6)
# 檐口标高 = 楼层 3000 + 层高 2800 = 5800。
# 板顶 = 坡面 + 1mm（避开和墙顶共面闪烁）+ 板厚 120 的竖直投影 120/cos30 = 138.6
LIFT = round(1.0 + 120.0 / Math.cos(Math::PI / 6))
top_z = faces[0].points.map { |p| (p.z * MM).round(1) }.sort
check('顶面最低点 = 檐口 + 1mm + 板厚', top_z.first, round(5800.0 + LIFT))
check('顶面最高点 = 5800 + 3464.1 + 1mm + 板厚', top_z.last, round(5800.0 + 3464.1 + LIFT))
low_z = faces[1].points.map { |p| (p.z * MM).round(1) }.sort
check('底面比顶面低 120/cos30（板厚垂直于坡面）', round(low_z.first - top_z.first), round(-120.0 / Math.cos(Math::PI / 6)))

gable = parts[2]
gfaces = gable.entities.items.grep(Sketchup::Face)
check('山墙是一块单面', gfaces.length, 1)
check('山墙用了墙材质', gfaces.first.material, mats[:wall])
gz = gfaces.first.points.map { |p| (p.z * MM).round(1) }.sort
check('山墙从檐口 5800 起', gz.first, 5800.0)
check('山墙到 5800 + 3464.1', gz.last, round(5800.0 + 3464.1))

# 没有 roofs 时不出坡屋面
empty = Sketchup::Group.new
B.build_pitched_roofs(empty, { z: 0.0, plan: {} }, mats, tags, [], { roofs: 0 })
check('没有 roofs 时不建', empty.entities.items.grep(Sketchup::Group).length, 0)

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)
