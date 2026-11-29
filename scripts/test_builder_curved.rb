# encoding: utf-8
# 弧形墙展开：plan.json 的 curve 按 5° 采样成弦段，门窗按弧长映射到弦上。
# 展开规则必须和 cad 技能的 plan_curve.expand_curved_walls 完全一致 —— plan_verify 用 python 侧展开后的
# plan 去核对 SketchUp 建出来的模型，两边步长或 id 规则一漂移，核对就会整片报「墙 W1：模型里没有」。
load File.expand_path('../resources/skills/sketchup/scripts/plan_builder_floor.rb', __dir__)

B = DesignAgentPlanBuilder
$pass = 0
$fail = []

def check(name, got, want, tol = 0.5)
  ok = want.is_a?(Numeric) && got.is_a?(Numeric) ? (got - want).abs <= tol : got == want
  ok ? $pass += 1 : $fail << "#{name}：得到 #{got.inspect}，期望 #{want.inspect}"
end

wall = {
  'id' => 'W1',
  'start' => [2000.0, 0.0],
  'end' => [0.0, 2000.0],
  'thickness' => 200,
  'height' => 2800,
  'curve' => { 'center' => [0.0, 0.0], 'radius' => 2000.0, 'start_angle' => 0.0, 'end_angle' => 90.0, 'direction' => 1 }
}
window = { 'id' => 'C1', 'type' => 'window', 'wall' => 'W1', 'offset' => 1000.0, 'width' => 700.0, 'sill' => 900.0, 'height' => 1200.0 }
straight = { 'id' => 'W2', 'start' => [0.0, 0.0], 'end' => [1000.0, 0.0], 'thickness' => 200, 'height' => 2800 }

walls, openings = B.expand_curved_walls([wall, straight], [window])

check('90° 弧按 5° 展开成 18 段', walls.length, 19)
check('展开后 id 从 W1-1 起', walls[0]['id'], 'W1-1')
check('展开后 id 到 W1-18', walls[17]['id'], 'W1-18')
check('首段起点在 0°', walls[0]['start'], [2000.0, 0.0])
check('末段终点在 90°', walls[17]['end'].map { |v| v.round(1) }, [0.0, 2000.0])
check('每段继承墙厚', walls[3]['thickness'], 200)
check('每段继承层高', walls[3]['height'], 2800)
check('直线墙原样保留', walls[18]['id'], 'W2')

check('一个洞口被拆到多段弦上', openings.length, 5)
check('洞口从第 6 段开始', openings[0]['wall'], 'W1-6')
check('洞口最后一段是第 10 段', openings[4]['wall'], 'W1-10')
check('首段剩余宽度', openings[0]['width'].round(1), 47.2, 0.2)
check('整段宽度按弦长缩放', openings[1]['width'].round(1), 174.5, 0.2)
check('末段剩余宽度', openings[4]['width'].round(1), 129.2, 0.2)
check('拆开的宽度合计≈原洞口宽', openings.sum { |o| o['width'] }.round(1), 700.0, 1.0)
check('洞口 id 不变', openings.all? { |o| o['id'] == 'C1' }, true)
check('洞口窗台与高度不变', [openings[2]['sill'], openings[2]['height']], [900.0, 1200.0])

# 曲线数据不完整时按普通墙处理，不能把墙丢掉
broken = { 'id' => 'W3', 'start' => [0.0, 0.0], 'end' => [500.0, 0.0], 'thickness' => 200, 'curve' => { 'radius' => 1000.0 } }
walls3, openings3 = B.expand_curved_walls([broken], [])
check('curve 不完整时墙原样保留', walls3.map { |w| w['id'] }, ['W3'])
check('curve 不完整时不产生洞口', openings3.length, 0)

puts "通过 #{$pass}，失败 #{$fail.length}"
$fail.each { |f| puts "  ✗ #{f}" }
exit($fail.empty? ? 0 : 1)
