# encoding: utf-8
# geometry_lint.rb 纯函数判读桩件测试（不碰 SketchUp API，与 test_builder_dimension_assert.rb 同风格）。
# 跑法：ruby scripts/test_builder_geometry_lint.rb

require 'json'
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

def box(x0, y0, z0, x1, y1, z1)
  { 'min_x' => x0, 'min_y' => y0, 'min_z' => z0,
    'max_x' => x1, 'max_y' => y1, 'max_z' => z1 }
end

puts '=== geometry_lint 纯函数判读 ==='

# 穿插：楼梯穿墙报精确冲突对与重叠体积
wall = { 'id' => 'W1', 'kind' => 'wall', 'box' => box(0, -100, 0, 3000, 100, 2800) }
stair = { 'id' => 'S1', 'kind' => 'stair', 'box' => box(500, -50, 0, 1500, 50, 1200) }
issues = DesignAgentGeometryLint.check_clash([wall, stair])
check('楼梯穿墙报冲突对', issues.length, 1)
check('配对口径', issues[0]['pair'], 'stair/wall')
check('重叠体积 mm³', issues[0]['overlap_mm3'], 120000000.0)
check('重叠体积 m³', issues[0]['overlap_m3'], 0.12)

# 跨专业碰撞：梁与风管、管线与洞口
beam = { 'id' => 'B-101', 'kind' => 'beam', 'level' => '1F', 'box' => box(0, 0, 2400, 6000, 300, 2900) }
duct = { 'id' => 'D-201', 'kind' => 'duct', 'level' => '1F', 'box' => box(1000, 100, 2500, 3000, 400, 2800) }
mep = DesignAgentGeometryLint.check_clash([beam, duct])
check('梁与风管碰撞被检出', mep.length, 1)
check('跨专业配对口径', mep[0]['pair'], 'beam/duct')
check('跨专业碰撞带楼层', mep[0]['level'], '1F')

# 墙角搭接与家具互撞不在非法配对表
w1 = { 'id' => 'W1', 'kind' => 'wall', 'box' => box(0, 0, 0, 3000, 200, 2800) }
w2 = { 'id' => 'W2', 'kind' => 'wall', 'box' => box(2800, 0, 0, 3000, 3000, 2800) }
check('墙角搭接不报', DesignAgentGeometryLint.check_clash([w1, w2]).length, 0)

# 悬空：台阶 min_z 与地坪差 300mm 报；二层柱落在楼板顶不报
floors = [{ 'level' => '1', 'top_z' => 0.0 }, { 'level' => '2', 'top_z' => 2800.0 }]
step = { 'id' => 'ST1', 'kind' => 'step', 'level' => '1', 'min_z' => 300.0 }
col = { 'id' => 'C2', 'kind' => 'column', 'level' => '2', 'min_z' => 2802.0 }
support = DesignAgentGeometryLint.check_support([step, col], floors)
check('悬空台阶报 floating', support.length, 1)
check('偏移量', support[0]['delta_mm'], 300.0)

# 拓扑：四面体翻转一个面 → flipped_normal（带符号体积仍 >0，证明体积判不出局部翻转）
pts = [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]]
faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
flipped = [faces[0], faces[1].reverse, faces[2], faces[3]]
topo = DesignAgentGeometryLint.check_topology([{ 'id' => 'M1', 'points' => pts, 'faces' => flipped }])
check('局部翻转被逐边检出', topo.count { |i| i['kind'] == 'flipped_normal' }, 3)

# 整体反转：全部面反向 → 一致性互逆仍过，靠带符号体积判
inverted = { 'id' => 'M1', 'points' => pts,
             'faces' => faces.map(&:reverse), 'signed_volume' => -166666.6667 }
topo2 = DesignAgentGeometryLint.check_topology([inverted])
check('整体反转靠体积判', topo2.map { |i| i['kind'] }, ['inverted_shell'])

# 非流形 / 重合面
degenerate = { 'id' => 'M2', 'points' => pts, 'faces' => faces + [faces[0], [0, 0, 1]] }
topo3 = DesignAgentGeometryLint.check_topology([degenerate])
kinds = topo3.map { |i| i['kind'] }
check('非流形边检出', kinds.include?('non_manifold_edge'), true)
check('重合面检出', kinds.include?('duplicate_face'), true)
check('退化面检出', kinds.include?('degenerate_face'), true)

# 多层对齐：柱偏移 30mm、轮廓重心偏移 60mm
levels = [
  { 'level' => '1', 'columns' => { 'C1' => [1000.0, 1000.0] }, 'outline_centroid' => [2000.0, 1500.0] },
  { 'level' => '2', 'columns' => { 'C1' => [1000.0, 1030.0] }, 'outline_centroid' => [2060.0, 1500.0] }
]
vert = DesignAgentGeometryLint.check_vertical_alignment(levels)
check('柱偏移告警', vert.count { |i| i['kind'] == 'column_offset' }, 1)
check('柱偏移量', vert.find { |i| i['kind'] == 'column_offset' }['offset_mm'], 30.0)
check('轮廓偏移告警', vert.count { |i| i['kind'] == 'outline_shift' }, 1)
check('轮廓偏移量', vert.find { |i| i['kind'] == 'outline_shift' }['shift_mm'], 60.0)

# lint 汇总入口：干净模型 passed=true
clean = DesignAgentGeometryLint.lint(
  objects: [{ 'id' => 'C1', 'kind' => 'column', 'level' => '1', 'min_z' => 1.0,
              'box' => box(0, 0, 0, 400, 400, 2800) }],
  floors: [{ 'level' => '1', 'top_z' => 0.0 }],
  meshes: [{ 'id' => 'M1', 'points' => pts, 'faces' => faces, 'signed_volume' => 166666.6667 }],
  levels: [{ 'level' => '1', 'columns' => { 'C1' => [200.0, 200.0] } },
           { 'level' => '2', 'columns' => { 'C1' => [205.0, 200.0] } }]
)
check('干净模型通过', clean['passed'], true)
check('干净模型 0 issue', clean['issue_count'], 0)

# 汇总：楼梯穿墙 + 悬空台阶两类 high 都在
dirty = DesignAgentGeometryLint.lint(
  objects: [stair, wall, step],
  floors: [{ 'level' => '1', 'top_z' => 0.0 }]
)
check('脏模型不通过', dirty['passed'], false)
check('high 数', dirty['high_count'], 2)

puts "\n通过 #{$passed}，失败 #{$failed}"
exit($failed.zero? ? 0 : 1)
