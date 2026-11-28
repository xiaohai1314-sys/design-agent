# encoding: utf-8
# 用假的 SketchUp API 跑 plan_builder 的家具体块，验证拆块数、高度、旋转。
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

  class Face
    attr_accessor :normal, :material, :back_material
    attr_reader :points, :extrusion, :entityID
    def initialize(points)
      @points = points
      @normal = Geom::Point3d.new(0, 0, 1)
      @entityID = Sketchup.next_id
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

def check(name, got, want, tol = 0.5)
  ok = want.is_a?(Numeric) && got.is_a?(Numeric) ? (got - want).abs <= tol : got == want
  ok ? $pass += 1 : $fail << "#{name}：得到 #{got.inspect}，期望 #{want.inspect}"
end

def parts(category, w, d, h = nil)
  B.furniture_parts(category, w.to_f, d.to_f, (h || B::FURNITURE_HEIGHT[category] || 600.0).to_f)
end

# ---------------------------------------------------------------- 拆块
check('床 3 块', parts('bed', 1500, 2000).length, 3)
check('沙发 4 块', parts('sofa', 2000, 900).length, 4)
check('桌子 5 块（台面 + 4 腿）', parts('table', 1200, 800).length, 5)
check('椅子 2 块', parts('chair', 450, 450).length, 2)
check('衣柜 1 块', parts('wardrobe', 1200, 600).length, 1)
check('认不出的类别退回 1 块', parts('weird_thing', 800, 800).length, 1)

# ---------------------------------------------------------------- 高度
bed = parts('bed', 1500, 2000)
check('床垫顶 = 床高 500', bed[1][5], 500.0)
check('床头板顶 900', bed[2][5], 900.0)
check('床头板占背面 80', [bed[2][2], bed[2][3]], [920.0, 1000.0])
table = parts('table', 1200, 800)
check('台面 720–750', [table[0][4], table[0][5]], [720.0, 750.0])
check('桌腿在四角', table[1][0..3], [-600.0, -540.0, -400.0, -340.0])
sofa = parts('sofa', 2000, 900)
check('沙发靠背顶 = 800', sofa[1][5], 800.0)
check('扶手顶 620', sofa[2][5], 620.0)
check('认不出类别高度 600', parts('weird_thing', 800, 800)[0][5], 600.0)

# ---------------------------------------------------------------- 旋转
rect = { 'cx' => 0.0, 'cy' => 0.0, 'width' => 1000.0, 'depth' => 400.0, 'rotation' => 0.0 }
poly = B.furniture_rect_poly(rect, -500.0, 500.0, -200.0, 200.0)
check('不旋转时角点', poly[0], [-500.0, -200.0])
rot = rect.merge('rotation' => 90.0)
poly90 = B.furniture_rect_poly(rot, -500.0, 500.0, -200.0, 200.0)
check('旋转 90° 后角点', poly90[0].map { |v| v.round(1) }, [200.0, -500.0])
check('旋转后长边仍是 1000', Math.hypot(poly90[1][0] - poly90[0][0], poly90[1][1] - poly90[0][1]).round(1), 1000.0)
check('旋转后短边仍是 400', Math.hypot(poly90[2][0] - poly90[1][0], poly90[2][1] - poly90[1][1]).round(1), 400.0)

# ---------------------------------------------------------------- 端到端
root = Sketchup::Group.new
mats = { furniture: Object.new }
tags = { furniture: Object.new }
warnings = []
counters = { furniture: 0 }
items = [
  { 'id' => 'F1', 'name' => '双人床', 'category' => 'bed', 'rect' => { 'cx' => 2000.0, 'cy' => 1500.0, 'width' => 1500.0, 'depth' => 2000.0, 'rotation' => 0.0 } },
  { 'id' => 'F2', 'name' => '衣柜', 'category' => 'wardrobe', 'polygon' => [[0, 0], [600, 0], [600, 2000], [0, 2000]] },
  { 'id' => 'F3', 'name' => '怪东西', 'category' => 'mystery', 'rect' => { 'cx' => 0.0, 'cy' => 0.0, 'width' => 0.0, 'depth' => 0.0 } }
]
B.build_furniture(root, { z: 3000.0, name: '二层' }, items, {}, mats, tags, warnings, counters)

groups = root.entities.items.grep(Sketchup::Group)
check('两件有效家具各建一个组（零尺寸的跳过）', groups.length, 2)
check('计数 2', counters[:furniture], 2)
check('没有警告', warnings, [])
check('组名带层名', groups[0].name, '家具 双人床 二层')
check('图层设上了', groups[0].layer, tags[:furniture])
check('属性 kind', groups[0].attributes[['design_agent', 'kind']], 'furniture')
bed_group = groups[0]
check('床建了 3 个体块', bed_group.entities.items.grep(Sketchup::Group).length, 3)
# 楼面在 3000，床垫 120–500 → 3120–3500
zs = bed_group.entities.items.grep(Sketchup::Group).map do |g|
  f = g.entities.items.grep(Sketchup::Face).first
  [(f.points[0].z * MM).round(1), ((f.points[0].z + f.extrusion) * MM).round(1)]
end.sort
check('体块从本层楼面起', zs.first[0], 3000.0)
check('最高的是床头板 3000 + 900', zs.map { |z| z[1] }.max, 3900.0)
wardrobe = groups[1]
check('衣柜 1 个体块', wardrobe.entities.items.grep(Sketchup::Group).length, 1)

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)
