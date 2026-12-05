# encoding: utf-8
# 参数化组件库（plan_components.rb）布局数学的桩件测试：布局函数是纯函数，
# 不碰 SketchUp API，这里直接校验参数 → 关键尺寸的计算结果。
# 与 Blender 线 test_components_layout.py 同一组断言口径。

$pass = 0
$fail = []
def check(name, actual, expected)
  if actual == expected
    $pass += 1
  else
    $fail << "#{name}：期望 #{expected.inspect}，实际 #{actual.inspect}"
  end
end

load File.expand_path('../resources/skills/sketchup/scripts/plan_components.rb', __dir__)

# ---------------------------------------------------------------- 门
d = DesignAgentComponents.door_layout('opening_w' => 900, 'opening_h' => 2100)
check('单开门带门套总宽', d['key_dims']['overall_w'], 1080.0)
check('单开门带门套总高', d['key_dims']['overall_h'], 2190.0)
check('单开门扇数', d['key_dims']['leaf_count'], 1)
d2 = DesignAgentComponents.door_layout('opening_w' => 1500, 'double' => true, 'with_frame' => false)
check('双开门扇数', d2['key_dims']['leaf_count'], 2)
check('双开无门套总宽', d2['key_dims']['overall_w'], 1500.0)

# ---------------------------------------------------------------- 窗
w = DesignAgentComponents.window_layout('kind' => 'floor', 'height' => 2400, 'sill' => 900)
check('落地窗窗台强制为 0', w['key_dims']['sill'], 0.0)
ws = DesignAgentComponents.window_layout('kind' => 'sliding')
names = ws['parts'].map { |p| p['name'] }
check('推拉窗两扇', [names.include?('推拉扇框_1'), names.include?('推拉扇框_2')], [true, true])

# ---------------------------------------------------------------- 楼梯
s = DesignAgentComponents.stair_layout('floor_h' => 3000, 'max_riser' => 175)
check('层高 3000 级数', s['key_dims']['risers'], 18)
check('实际步高不超上限', s['key_dims']['riser_h'] <= 175, true)
steps = s['parts'].select { |p| p['name'].include?('踏步') }
check('直跑踏步数 = 级数 - 1', steps.length, 17)
top = steps.map { |p| p['center'][2] + p['size'][2] / 2 }.max
check('最高踏步顶 = 层高 - 步高', (top - (3000 - s['key_dims']['riser_h'])).abs < 0.15, true)
sd = DesignAgentComponents.stair_layout('floor_h' => 3300, 'kind' => 'double')
check('双跑有休息平台', sd['parts'].any? { |p| p['name'] == '休息平台' }, true)
check('双跑两段级数之和', sd['key_dims']['flight1_risers'] + sd['key_dims']['flight2_risers'],
      sd['key_dims']['risers'])

# L 形转角（平台）：层高 3600 → 21 级，自动 11 + 10
sq = DesignAgentComponents.stair_layout('floor_h' => 3600, 'kind' => 'quarter')
check('L 形两段级数之和', sq['key_dims']['flight1_risers'] + sq['key_dims']['flight2_risers'], 21)
check('L 形有休息平台', sq['parts'].any? { |p| p['name'] == '休息平台' }, true)
f2 = sq['parts'].select { |p| p['name'].start_with?('梯段二_踏步') }
check('L 形第二段踏步数 = 第二段级数', f2.length, sq['key_dims']['flight2_risers'])
check('L 形左转第二段向 +Y', f2.all? { |p| p['center'][1] > 0 }, true)
top2 = f2.map { |p| p['center'][2] + p['size'][2] / 2 }.max
check('L 形第二段最高踏步顶 = 层高', (top2 - 3600).abs < 0.15, true)
sqr = DesignAgentComponents.stair_layout('floor_h' => 3600, 'kind' => 'quarter', 'direction' => 'right')
f2r = sqr['parts'].select { |p| p['name'].start_with?('梯段二_踏步') }
check('L 形右转第二段向 -Y', f2r.all? { |p| p['center'][1] < 0 }, true)
sq8 = DesignAgentComponents.stair_layout('floor_h' => 3600, 'kind' => 'quarter', 'risers1' => 8)
check('L 形指定第一段级数', sq8['key_dims']['flight1_risers'], 8)
check('L 形指定后第二段级数', sq8['key_dims']['flight2_risers'], 13)

# 扇形转角：L 形与双跑各一份（扇形级数默认 3，三段之和 = 总级数，无平台）
sqw = DesignAgentComponents.stair_layout('floor_h' => 3600, 'kind' => 'quarter', 'turn' => 'winder')
wind = sqw['parts'].select { |p| p['name'].include?('扇形踏步') }
check('L 形扇形踏步数', wind.length, 3)
check('L 形扇形无平台', sqw['parts'].any? { |p| p['name'].start_with?('休息平台') }, false)
check('L 形扇形三段级数之和',
      sqw['key_dims']['flight1_risers'] + sqw['key_dims']['winder_risers'] + sqw['key_dims']['flight2_risers'], 21)
sdw = DesignAgentComponents.stair_layout('floor_h' => 3300, 'kind' => 'double', 'turn' => 'winder')
check('双跑扇形三段级数之和',
      sdw['key_dims']['flight1_risers'] + sdw['key_dims']['winder_risers'] + sdw['key_dims']['flight2_risers'], 19)
check('双跑扇形无平台', sdw['parts'].any? { |p| p['name'] == '休息平台' }, false)

# 三跑：层高 3600 → 21 级，三段均分，两个休息平台
st = DesignAgentComponents.stair_layout('floor_h' => 3600, 'kind' => 'three')
check('三跑两个平台',
      [st['parts'].any? { |p| p['name'] == '休息平台_1' },
       st['parts'].any? { |p| p['name'] == '休息平台_2' }], [true, true])
check('三跑三段级数之和',
      st['key_dims']['flight1_risers'] + st['key_dims']['flight2_risers'] + st['key_dims']['flight3_risers'], 21)

# 螺旋：层高 3000 → 18 级，踏步数 = 级数，有中心柱，总转角 360
ssp = DesignAgentComponents.stair_layout('floor_h' => 3000, 'kind' => 'spiral')
ssteps = ssp['parts'].select { |p| p['name'].start_with?('螺旋踏步') }
check('螺旋踏步数 = 级数', ssteps.length, 18)
check('螺旋有中心柱', ssp['parts'].any? { |p| p['name'] == '中心柱' }, true)
check('螺旋设计外径（key_dims）', ssp['key_dims']['overall_w'], 2200.0)
check('螺旋总转角', ssp['key_dims']['total_angle'], 360.0)

# 弧形：内径 2400 + 梯宽 1050 = 外径 3450，踏步数 = 级数
scv = DesignAgentComponents.stair_layout('floor_h' => 3000, 'kind' => 'curved')
csteps = scv['parts'].select { |p| p['name'].start_with?('弧形踏步') }
check('弧形踏步数 = 级数', csteps.length, 18)
check('弧形内径', scv['key_dims']['inner_r'], 2400.0)
check('弧形外径', scv['key_dims']['outer_r'], 3450.0)

# 剪刀：层高 3300 → 19 级，两部各自级数 = 总级数，总宽 = 2*(2*550+100)+200
ssc = DesignAgentComponents.stair_layout('floor_h' => 3300, 'kind' => 'scissor')
check('剪刀甲梯级数', ssc['key_dims']['stair_a_risers'], 19)
check('剪刀乙梯级数', ssc['key_dims']['stair_b_risers'], 19)
check('剪刀总宽', ssc['key_dims']['overall_w'], 2600.0)
check('剪刀两部零件齐',
      [ssc['parts'].any? { |p| p['name'].start_with?('甲梯_') },
       ssc['parts'].any? { |p| p['name'].start_with?('乙梯_') }], [true, true])
b1 = ssc['parts'].select { |p| p['name'].start_with?('乙梯_梯段一_踏步') }
check('剪刀乙梯镜像（第一段向 -X 上行）', b1.first['center'][0] > b1.last['center'][0], true)

# ---------------------------------------------------------------- 栏杆
r = DesignAgentComponents.railing_layout('length' => 3000, 'clear' => 105, 'picket' => 15)
check('栏杆净距不超 105', r['key_dims']['actual_clear'] <= 105, true)
check('栏杆立杆数（节距 120 → 25 段）', r['key_dims']['picket_count'], 26)

# ---------------------------------------------------------------- 幕墙
c = DesignAgentComponents.curtain_wall_layout('width' => 3600, 'height' => 3300, 'bay' => 1200, 'row_h' => 1650)
check('幕墙格数', c['key_dims']['bays'], 3)
check('幕墙层数', c['key_dims']['rows'], 2)
check('幕墙嵌板数', c['key_dims']['panel_count'], 6)

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)
