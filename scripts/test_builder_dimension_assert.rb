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

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)
