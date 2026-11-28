# encoding: utf-8
# 家具体块：按 design-agent/furniture@1 的 category 拼体块。
#
# 由 plan_builder.rb 用 load 引入，不要单独 load。

module DesignAgentPlanBuilder
  # ---------------------------------------------------------------- 家具体块

  # 各类家具的默认高度（mm）。清单里没有高度，按类别给一个，认不出的类别用 600。
  FURNITURE_HEIGHT = {
    'bed' => 500.0, 'sofa' => 800.0, 'table' => 750.0, 'desk' => 750.0, 'chair' => 900.0,
    'wardrobe' => 2200.0, 'cabinet' => 2200.0, 'shelf' => 1800.0, 'kitchen' => 2200.0,
    'toilet' => 750.0, 'sink' => 850.0, 'basin' => 850.0, 'counter' => 900.0,
    'fridge' => 1800.0, 'washer' => 850.0, 'tv' => 1200.0, 'bathtub' => 550.0
  }.freeze

  # 每件家具拆成几个体块：局部坐标 u 沿宽（-w/2..w/2）、v 沿深（-d/2..d/2，+v 是背面），
  # 返回 [[u0, u1, v0, v1, z0, z1], ...]。比例对、轮廓对就行，不往细里做——AI 出图看的就是这两样。
  def self.furniture_parts(category, w, d, h)
    u0, u1 = -w / 2.0, w / 2.0
    v0, v1 = -d / 2.0, d / 2.0
    case category
    when 'bed'
      head = [80.0, d * 0.15].min
      [[u0, u1, v0, v1, 0.0, 120.0], [u0, u1, v0, v1, 120.0, h], [u0, u1, v1 - head, v1, 0.0, 900.0]]
    when 'sofa'
      back = [180.0, d * 0.35].min
      arm = [150.0, w * 0.15].min
      [[u0, u1, v0, v1 - back, 0.0, 420.0],
       [u0, u1, v1 - back, v1, 0.0, h],
       [u0, u0 + arm, v0, v1, 0.0, 620.0],
       [u1 - arm, u1, v0, v1, 0.0, 620.0]]
    when 'table', 'desk'
      leg = [60.0, w * 0.1, d * 0.1].min
      top = [h - 30.0, 0.0].max
      [[u0, u1, v0, v1, top, h],
       [u0, u0 + leg, v0, v0 + leg, 0.0, top],
       [u1 - leg, u1, v0, v0 + leg, 0.0, top],
       [u0, u0 + leg, v1 - leg, v1, 0.0, top],
       [u1 - leg, u1, v1 - leg, v1, 0.0, top]]
    when 'chair'
      back = [60.0, d * 0.2].min
      [[u0, u1, v0, v1, 400.0, 450.0], [u0, u1, v1 - back, v1, 450.0, h]]
    when 'toilet'
      tank = [200.0, d * 0.3].min
      [[u0, u1, v0, v1 - tank, 0.0, 400.0], [u0, u1, v1 - tank, v1, 0.0, h]]
    when 'sink', 'basin'
      [[u0, u1, v0, v1, 0.0, h - 50.0], [u0, u1, v0, v1, h - 50.0, h]]
    when 'kitchen'
      upper = [350.0, d * 0.5].min
      [[u0, u1, v0, v1, 0.0, 850.0], [u0, u1, v1 - upper, v1, 1600.0, h]]
    else
      [[u0, u1, v0, v1, 0.0, h]]
    end
  end

  # 局部矩形 → plan 坐标的四个角（按 rect 的中心和 rotation 旋转）
  def self.furniture_rect_poly(rect, u0, u1, v0, v1)
    cx = rect['cx'].to_f
    cy = rect['cy'].to_f
    a = rect['rotation'].to_f * Math::PI / 180.0
    ca = Math.cos(a)
    sa = Math.sin(a)
    [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map { |u, v| [cx + u * ca - v * sa, cy + u * sa + v * ca] }
  end

  # 家具清单（design-agent/furniture@1）：每件按类别拼几个体块，认不出的类别退回一个方块。
  # 只给室内效果图用，室外图和核对模型都不需要，由 opts[:include_furniture] 控制。
  def self.build_furniture(root, floor, items, _opts, mats, tags, warnings, counters)
    return if items.nil? || items.empty?
    z = floor[:z].to_f
    suffix = floor[:name] ? " #{floor[:name]}" : ''
    items.each do |item|
      label = item['name'] || item['id']
      rect = item['rect']
      poly = item['polygon']
      # 先在建组之前把无效的挑掉：尺寸为 0 或没有轮廓的，建了组再跳过会留下空组
      next if rect && (rect['width'].to_f < 1 || rect['depth'].to_f < 1)
      next if !rect && !(poly.is_a?(Array) && poly.length >= 3)
      attempt(warnings, "家具 #{label}", root.entities) do
        fg = root.entities.add_group
        fg.name = "家具 #{label}#{suffix}"
        fg.layer = tags[:furniture]
        fg.set_attribute(DICT, 'kind', 'furniture')
        fg.set_attribute(DICT, 'id', item['id'].to_s) if item['id']
        category = item['category'].to_s.downcase
        h = FURNITURE_HEIGHT[category] || 600.0
        if rect
          furniture_parts(category, rect['width'].to_f, rect['depth'].to_f, h).each do |u0, u1, v0, v1, pz0, pz1|
            prism(fg.entities, furniture_rect_poly(rect, u0, u1, v0, v1), z + pz0, z + pz1, mats[:furniture], '体块')
          end
        else
          prism(fg.entities, poly.map { |p| [p[0].to_f, p[1].to_f] }, z, z + h, mats[:furniture], '体块')
        end
        counters[:furniture] += 1
      end
    end
  end

  def self.read_furniture(path, warnings)
    file = path.to_s
    return nil unless File.exist?(file)
    doc = JSON.parse(File.read(file, encoding: 'UTF-8'))
    unless doc['schema'].to_s.start_with?('design-agent/furniture@')
      warnings << "家具清单 #{File.basename(file)} 的 schema 不是 design-agent/furniture@1，已忽略"
      return nil
    end
    Array(doc['items'])
  rescue => e
    warnings << "读家具清单失败（#{File.basename(file)}）：#{e.class}: #{e.message}"
    nil
  end

  # 家具清单按层分配：给一个路径就放在底层；给 {层号 => 路径} 就按层放
  def self.load_furniture(source, floors, multi, warnings)
    return {} if source.nil?
    out = {}
    if source.is_a?(Hash)
      source.each do |key, path|
        index = floors.index { |f| f[:level].to_s == key.to_s }
        if index.nil?
          warnings << "家具清单指定的层 #{key} 不在这个 building 里，已忽略"
          next
        end
        items = read_furniture(path, warnings)
        out[index] = items if items && !items.empty?
      end
    else
      items = read_furniture(source, warnings)
      return out if items.nil? || items.empty?
      warnings << '只给了一份家具清单：已放在底层，其他层要放家具请传 {层号 => 路径}' if multi
      out[0] = items
    end
    out
  end

  # 斜的三维多边形沿竖直方向向下挤出 thickness，做成一块屋面板（polygon 是板顶）。
  # 竖直挤出时相邻两块板在斜脊 / 天沟处共用同一个竖直切面，不会互相穿插
end
