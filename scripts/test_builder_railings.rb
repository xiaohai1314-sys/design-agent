# encoding: utf-8
# 用假的 SketchUp API 跑 plan_builder 的栏杆几何，验证立杆根数、位置、高度。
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

  class Face
    attr_accessor :normal, :material, :back_material
    attr_reader :points, :extrusion
    def initialize(points)
      @points = points
      @normal = Geom::Point3d.new(0, 0, 1)
    end
    def reverse!
      @normal = Geom::Point3d.new(0, 0, -1)
      self
    end
    def pushpull(dist)
      @extrusion = dist
      self
    end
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
    attr_reader :entities, :attributes
    def initialize
      @entities = Entities.new
      @attributes = {}
    end
    def set_attribute(dict, key, value); @attributes[[dict, key]] = value; end
  end
end

load File.expand_path('../resources/skills/sketchup/scripts/plan_builder.rb', __dir__)

MM = 25.4
$pass = 0
$fail = []

def check(name, got, want, tol = 0.5)
  ok = if want.is_a?(Numeric) && got.is_a?(Numeric)
         (got - want).abs <= tol
       else
         got == want
       end
  if ok
    $pass += 1
  else
    $fail << "#{name}：得到 #{got.inspect}，期望 #{want.inspect}"
  end
end

def faces_of(group)
  group.entities.items.grep(Sketchup::Face)
end

def groups_of(group)
  group.entities.items.grep(Sketchup::Group)
end

# ---------------------------------------------------------------- 1. 平栏杆
ents = Sketchup::Entities.new
mat = Object.new
pts = [[0.0, 0.0, 0.0], [2800.0, 0.0, 0.0]]
built = DesignAgentPlanBuilder.railing_strip(ents, pts, 0.0, 1050.0, mat, '栏板')

check('建出 1 段', built, 1)
seg = ents.items.grep(Sketchup::Group).first
check('扶手 + 下横杆两块', faces_of(seg).length, 2)

# 扶手：z 1000–1050；下横杆：z 0–40（换算回毫米）
bands = faces_of(seg).map { |f| f.points.map { |p| (p.z * MM).round(1) } }.map(&:uniq).sort
check('扶手在 1000–1050', bands.last, [1000.0, 1050.0])
check('下横杆在 0–40', bands.first, [0.0, 40.0])

posts = groups_of(seg)
check('立杆根数（2800 / 150 上取整 + 1）', posts.length, 20)
# 立杆底面是 4 个点，挤出高度 = 1000 - 40 = 960
check('立杆截面 40 见方', posts.map { |g| ((faces_of(g).first.points[1].x - faces_of(g).first.points[0].x) * MM).round(1) }.uniq, [40.0])
check('立杆高 960', posts.map { |g| (faces_of(g).first.extrusion * MM).round(1) }.uniq, [960.0])
# 间距 = 2800/19 = 147.4，净距 = 107.4 ≤ 110
centers = posts.map { |g| p = faces_of(g).first.points; (((p[0].x + p[1].x) / 2) * MM).round(1) }.sort
check('第一根中心在起点', centers.first, 0.0)
check('最后一根中心在终点', centers.last, 2800.0)
spacing = (centers[1] - centers[0]).round(1)
check('中心间距', spacing, (2800.0 / 19).round(1))
check('净距不超过 110', (spacing - 40).round(1) <= 110.0, true)
# 立杆从下横杆顶（40）到扶手底（1000）
f0 = faces_of(posts.first).first
check('立杆底 40', (f0.points[0].z * MM).round(1), 40.0)
check('立杆顶 1000', ((f0.points[0].z + f0.extrusion) * MM).round(1), 1000.0)

# ---------------------------------------------------------------- 2. 斜段（梯段扶手）
ents2 = Sketchup::Entities.new
pts2 = [[0.0, 0.0, 175.0], [0.0, 3000.0, 1400.0]]
DesignAgentPlanBuilder.railing_strip(ents2, pts2, 0.0, 1050.0, mat, '扶手')
seg2 = ents2.items.grep(Sketchup::Group).first
posts2 = groups_of(seg2)
check('斜段立杆根数（3000 / 150 上取整 + 1）', posts2.length, 21)
first_post = faces_of(posts2.first).first
last_post = faces_of(posts2.last).first
check('起点立杆底 = 踏步面 175 + 40', (first_post.points[0].z * MM).round(1), 215.0)
check('起点立杆顶 1175', ((first_post.points[0].z + first_post.extrusion) * MM).round(1), 1175.0)
check('终点立杆底 = 平台 1400 + 40', (last_post.points[0].z * MM).round(1), 1440.0)
check('终点立杆顶 2400', ((last_post.points[0].z + last_post.extrusion) * MM).round(1), 2400.0)

# ---------------------------------------------------------------- 3. 退化与短段
check('长度为 0 不建', DesignAgentPlanBuilder.railing_strip(Sketchup::Entities.new, [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]], 0.0, 1050.0, mat, 'x'), 0)
short = Sketchup::Entities.new
DesignAgentPlanBuilder.railing_strip(short, [[0.0, 0.0, 0.0], [100.0, 0.0, 0.0]], 0.0, 1050.0, mat, 'x')
check('100 长的短栏杆仍有 2 根立杆', groups_of(short.items.grep(Sketchup::Group).first).length, 2)

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)
