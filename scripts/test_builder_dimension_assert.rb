# encoding: utf-8
# dimension_assert.rb 的 compare 纯函数桩件测试（不碰 SketchUp API）。
# 与 Blender 线 test_dimension_assert.py 同一组断言口径。

$pass = 0
$fail = []
def check(name, actual, expected)
  if actual == expected
    $pass += 1
  else
    $fail << "#{name}：期望 #{expected.inspect}，实际 #{actual.inspect}"
  end
end

load File.expand_path('../resources/skills/sketchup/scripts/dimension_assert.rb', __dir__)

r = DesignAgentDimensionAssert.compare(
  { 'wall_len' => 8405 },
  [{ 'id' => 'wall_len', 'label' => '南墙长', 'expected_mm' => 8400 }]
)
check('容差内 pass', r[0]['status'], 'pass')
check('偏差值', r[0]['deviation_mm'], 5.0)
check('整体通过', DesignAgentDimensionAssert.passed?(r), true)

r2 = DesignAgentDimensionAssert.compare(
  { 'storey_h' => 3150 },
  [{ 'id' => 'storey_h', 'label' => '层高', 'expected_mm' => 3000, 'tolerance_mm' => 20 }]
)
check('超差 fail', r2[0]['status'], 'fail')

r3 = DesignAgentDimensionAssert.compare(
  {},
  [{ 'id' => 'win_w', 'label' => '窗宽', 'expected_mm' => 1500 }]
)
check('没测到 missing', r3[0]['status'], 'missing')
check('missing 不算通过', DesignAgentDimensionAssert.passed?(r3), false)

# 空断言结果不能算通过（否则缺测时误判闸门通过）
check('空结果不算通过', DesignAgentDimensionAssert.passed?([]), false)

# BoundingBox(width=X, height=Y, depth=Z) 的轴序回归：桩件必须真实取到 Z 轴
class FakeBounds
  def width; 100.0; end   # X
  def height; 250.0; end  # Y
  def depth; 3000.0; end  # Z
end

# group_dim 的轴序必须映射为 X=width / Y=height / Z=depth（层高取 depth=3000mm）
dims = DesignAgentDimensionAssert.bounding_box_dims(FakeBounds.new)
check('BoundingBox 轴序 X', dims[0], 100.0)
check('BoundingBox 轴序 Y', dims[1], 250.0)
check('BoundingBox 轴序 Z', dims[2], 3000.0)

# ---------------------------------------------------------------- 尺寸数据文件
load File.expand_path('../resources/skills/sketchup/scripts/dimension_source.rb', __dir__)

sample = {
  'schema' => 'design-agent/dimension-source@1', 'unit' => 'mm',
  'dimensions' => [
    { 'id' => 'storey_h', 'label' => '层高', 'expectedMm' => 3600, 'toleranceMm' => 10,
      'provenance' => 'given',
      'measure' => { 'kind' => 'group_dim', 'name' => '墙体_南侧_01', 'axis' => 'z' } },
    { 'id' => 'bx_only', 'label' => 'Blender 测点', 'expectedMm' => 100,
      'measure' => { 'kind' => 'object_dim', 'object' => '墙', 'host' => 'blender' } }
  ],
  'components' => [
    { 'name' => '主楼梯', 'component' => 'stair',
      'params' => { 'floor_h' => 3600, 'kind' => 'double' }, 'origin' => [100, 200, 0] }
  ]
}
check('数据文件校验通过', DesignAgentDimensionSource.validate(sample), [])
bad = { 'schema' => 'x@0', 'unit' => 'm',
        'dimensions' => [{ 'id' => 'a', 'expectedMm' => 1 }, { 'id' => 'a', 'expectedMm' => 2 }] }
errs = DesignAgentDimensionSource.validate(bad)
check('坏文件报 schema', errs.any? { |e| e.include?('schema') }, true)
check('坏文件报单位', errs.any? { |e| e.include?('单位必须为 mm') }, true)
check('坏文件报重复 id', errs.any? { |e| e.include?('尺寸 id 重复：a') }, true)
exps = DesignAgentDimensionSource.expectations_for_assert(sample)
check('期望转 snake_case', exps[0]['expected_mm'], 3600.0)
check('期望带容差', exps[0]['tolerance_mm'], 10.0)
check('measure 透传为 source', exps[0]['source']['kind'], 'group_dim')
check('host 不符不带 source', exps[1].key?('source'), false)
entry = DesignAgentDimensionSource.component_params(sample, '主楼梯')
check('按条目名取组件', entry['component'], 'stair')
check('按条目名取参数', entry['params']['floor_h'], 3600)
check('按条目名取原点', entry['origin'], [100.0, 200.0, 0.0])
begin
  DesignAgentDimensionSource.component_params(sample, '不存在')
  check('取不到条目报错', '未报错', '应报错')
rescue RuntimeError => e
  check('取不到条目报错', e.message.include?('没有组件条目'), true)
end

# ---------------------------------------------------------------- 斜墙局部尺寸口径
local_len_in = 200.0       # 定义局部长度 200 英寸 = 5080mm
scale = 1.0
aabb_in = 220.0            # 旋转 25° 后世界 AABB 被放大
real_mm = DesignAgentDimensionAssert.local_dim_mm(local_len_in, scale)
world_mm = DesignAgentDimensionAssert.local_dim_mm(local_len_in, scale, true, aabb_in)
check('斜墙局部尺寸不被旋转投影放大', real_mm, 5080.0)
check('世界 AABB 模式显式返回放大值', world_mm, 5588.0)
check('缩放分量被计入', DesignAgentDimensionAssert.local_dim_mm(local_len_in, 1.5), 7620.0)

# 变换矩阵 16 元素：x/y 轴缩放分别为 1.5 / 2.0，第三列正交单位向量
scales = DesignAgentDimensionAssert.transformation_scales(
  [1.5, 0, 0, 0,  0, 2.0, 0, 0,  0, 0, 1.0, 0,  0, 0, 0, 1.0]
)
check('变换矩阵 x 轴缩放', scales[0], 1.5)
check('变换矩阵 y 轴缩放', scales[1], 2.0)
check('变换矩阵 z 轴缩放', scales[2], 1.0)

# 齐次因子：scaling(2.0) 把 w 放在 m[15]=0.5，前三列模长全为 1.0
w_scales = DesignAgentDimensionAssert.transformation_scales(
  [1.0, 0, 0, 0,  0, 1.0, 0, 0,  0, 0, 1.0, 0,  0, 0, 0, 0.5]
)
check('齐次因子 w=0.5 时 x 缩放', w_scales[0], 2.0)
check('齐次因子 w=0.5 时 y 缩放', w_scales[1], 2.0)
check('齐次因子 w=0.5 时 z 缩放', w_scales[2], 2.0)

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)

