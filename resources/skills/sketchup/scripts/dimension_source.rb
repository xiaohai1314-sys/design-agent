# encoding: utf-8
# 尺寸数据文件加载器（数据源唯一，精度三缺口第 1 项）。
#
# 规格 design-agent/dimension-source@1，口径以运行时
# src/runtime/tools/dimensionSource.ts 为准：一份 dimension_source.json =
# 基准（原点/标高基准）+ 楼层表 + 关键尺寸表 + 组件参数区，建模任务的
# 尺寸只许有这一个源头——组件参数与断言期望都从它读，要改尺寸先改文件。
#
# 本模块只做加载与转换（不碰 SketchUp API），可在桩件测试里独立验证，
# 供 dimension_assert.rb（check_source）与 plan_components.rb
# （build_from_source）共用：
# - load_source(path)：读文件 + 校验（schema / 单位非毫米 / 重复 id / 必填）
# - expectations_for_assert(data)：转成 dimension_assert 的 expectations
#   （measure 透传为 source；measure.host 与本宿主不符时不带 source，
#   该项在断言里会报 missing，不伪造实测口径）
# - component_params(data, name)：按条目名取 {component, params, origin}

require 'json'

module DesignAgentDimensionSource
  SCHEMA = 'design-agent/dimension-source@1'
  PROVENANCES = %w[given measured estimated].freeze

  # 返回问题清单（空 = 合法）。与 TS 侧 parseDimensionSource 同一组规则。
  def self.validate(data)
    errors = []
    return ['尺寸数据文件必须是 JSON 对象'] unless data.is_a?(Hash)
    if data['schema'] != SCHEMA
      errors << "schema 必须是 #{SCHEMA}，实际 #{data['schema'].inspect}"
    end
    if !data['unit'].nil? && data['unit'] != 'mm'
      errors << "单位必须为 mm，实际 #{data['unit'].inspect}（不做静默换算，先换成毫米再落文件）"
    end
    datum = data['datum']
    if !datum.nil?
      if !datum.is_a?(Hash)
        errors << 'datum 必须是对象'
      else
        origin = datum['origin'] || [0, 0, 0]
        unless origin.is_a?(Array) && origin.length == 3 && origin.all? { |v| v.is_a?(Numeric) }
          errors << 'datum.origin 必须是 [x, y, z] 三个有限数（毫米）'
        end
        base = datum['elevationBaseMm'] || 0
        errors << 'datum.elevationBaseMm 必须是有限数（毫米）' unless base.is_a?(Numeric)
      end
    end
    seen = {}
    (data['storeys'] || []).each_with_index do |s, i|
      if !s.is_a?(Hash) || s['name'].to_s.empty?
        errors << "storeys[#{i}].name 缺失或为空"
        next
      end
      errors << "楼层名重复：#{s['name']}" if seen[s['name']]
      seen[s['name']] = true
      unless s['heightMm'].is_a?(Numeric) && s['heightMm'] > 0
        errors << "storeys[#{i}]（#{s['name']}）.heightMm 必须是正数（毫米）"
      end
      unless s['elevationMm'].is_a?(Numeric)
        errors << "storeys[#{i}]（#{s['name']}）.elevationMm 必须是有限数（毫米）"
      end
    end
    seen = {}
    (data['dimensions'] || []).each_with_index do |d, i|
      if !d.is_a?(Hash) || d['id'].to_s.empty?
        errors << "dimensions[#{i}].id 缺失或为空"
        next
      end
      errors << "尺寸 id 重复：#{d['id']}" if seen[d['id']]
      seen[d['id']] = true
      unless d['expectedMm'].is_a?(Numeric)
        errors << "dimensions[#{i}]（#{d['id']}）.expectedMm 必须是有限数（毫米）"
      end
      tol = d['toleranceMm']
      if !tol.nil? && !(tol.is_a?(Numeric) && tol > 0)
        errors << "dimensions[#{i}]（#{d['id']}）.toleranceMm 必须是正数（毫米）"
      end
      prov = d['provenance']
      if !prov.nil? && !PROVENANCES.include?(prov)
        errors << "dimensions[#{i}]（#{d['id']}）.provenance 必须是 given / measured / estimated 之一"
      end
    end
    seen = {}
    (data['components'] || []).each_with_index do |c, i|
      if !c.is_a?(Hash) || c['name'].to_s.empty?
        errors << "components[#{i}].name 缺失或为空"
        next
      end
      errors << "组件条目名重复：#{c['name']}" if seen[c['name']]
      seen[c['name']] = true
      errors << "components[#{i}]（#{c['name']}）.params 必须是对象" unless c['params'].is_a?(Hash)
      origin = c['origin']
      if !origin.nil? && !(origin.is_a?(Array) && origin.length == 3 && origin.all? { |v| v.is_a?(Numeric) })
        errors << "components[#{i}]（#{c['name']}）.origin 必须是 [x, y, z] 三个有限数（毫米）"
      end
    end
    errors
  end

  def self.load_source(path)
    data = JSON.parse(File.read(path, encoding: 'UTF-8'))
    errors = validate(data)
    raise "尺寸数据文件校验失败：#{errors.join('；')}" unless errors.empty?
    data
  end

  # 数据文件的关键尺寸表 → dimension_assert 的 expectations（snake_case）。
  def self.expectations_for_assert(data)
    (data['dimensions'] || []).map do |d|
      exp = { 'id' => d['id'], 'label' => d['label'] || d['id'],
              'expected_mm' => d['expectedMm'].to_f }
      exp['tolerance_mm'] = d['toleranceMm'].to_f unless d['toleranceMm'].nil?
      measure = d['measure']
      if measure.is_a?(Hash)
        host = measure['host']
        if host.nil? || host == 'sketchup'
          exp['source'] = measure.reject { |k, _v| k == 'host' }
        end
      end
      exp
    end
  end

  # 按条目名取组件参数；找不到报错，不许退回现编参数。
  def self.component_params(data, name)
    (data['components'] || []).each do |c|
      next unless c['name'] == name
      result = { 'component' => c['component'], 'params' => (c['params'] || {}).dup }
      result['origin'] = c['origin'].map(&:to_f) unless c['origin'].nil?
      return result
    end
    names = (data['components'] || []).map { |c| c['name'] }
    raise "尺寸数据文件里没有组件条目「#{name}」（现有：#{names.join('、')}）"
  end
end
