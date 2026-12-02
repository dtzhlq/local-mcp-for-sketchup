# frozen_string_literal: true

module AlmaSketchupMCP
  module TimberGenericFields
    extend self
    ROOT = 'alma.timber.assembly'
    FAMILIES = {
      'frame_grid'=>['柱网',%w[column_height_mm column_diameter_mm beam_width_mm beam_height_mm purlin_width_mm purlin_height_mm]],
      'path_frame'=>['廊架',%w[column_height_mm column_diameter_mm beam_width_mm beam_height_mm purlin_width_mm purlin_height_mm]],
      'beam_purlin'=>['梁檩',%w[width_mm height_mm start_mm end_mm]],
      'roof_unit'=>['屋面',%w[type rise_mm eave_projection_mm eave_lift_mm rafter_width_mm rafter_height_mm rafter_spacing_mm board_thickness_mm tile_pitch_mm tile_length_mm tile_thickness_mm tile_detail]],
      'eave_unit'=>['檐部',%w[rafter_width_mm rafter_height_mm rafter_spacing_mm]],
      'bracket_or_seat'=>['柱头承托',%w[width_mm depth_mm height_mm]],
      'enclosure_opening'=>['围护及洞口',%w[width_mm height_mm thickness_mm opening opening_width_mm opening_height_mm opening_base_mm]],
      'joinery_panel'=>['门窗',%w[width_mm height_mm thickness_mm base_mm frame_width_mm bars open_angle_deg]],
      'rail_seat'=>['栏杆或坐凳',%w[height_mm depth_mm thickness_mm]],
      'site_piece'=>['庭院构件',%w[width_mm depth_mm height_mm wall_mm]],
      'explicit_geometry'=>['显式几何',%w[shape_json]]
    }.freeze
    LABELS = {
      'member_overrides'=>'指定构件的局部参数（JSON）','bay_lengths'=>'各跨面阔（毫米数组）','project_parameters'=>'其他设计参数（JSON）','topology_changes'=>'增删跨记录（JSON）',
      'column_height_mm'=>'柱高','column_diameter_mm'=>'柱径','beam_width_mm'=>'梁宽','beam_height_mm'=>'梁高',
      'purlin_width_mm'=>'檩宽','purlin_height_mm'=>'檩高','depth_mm'=>'进深','width_mm'=>'宽','height_mm'=>'高',
      'thickness_mm'=>'厚度','base_mm'=>'底标高','frame_width_mm'=>'框宽','bars'=>'窗棂数','open_angle_deg'=>'开启角度',
      'start_mm'=>'起点 XYZ（毫米数组）','end_mm'=>'终点 XYZ（毫米数组）','shape_json'=>'几何参数（JSON）',
      'rise_mm'=>'举高','eave_projection_mm'=>'出檐','eave_lift_mm'=>'起翘','rafter_width_mm'=>'椽宽','rafter_height_mm'=>'椽高',
      'rafter_spacing_mm'=>'椽距','board_thickness_mm'=>'望板厚','tile_pitch_mm'=>'瓦垄间距','tile_length_mm'=>'瓦长',
      'tile_thickness_mm'=>'瓦厚','type'=>'屋面形式','tile_detail'=>'瓦面精度','opening'=>'洞口形式','opening_width_mm'=>'洞口宽',
      'opening_height_mm'=>'洞口高','opening_base_mm'=>'洞口底标高','wall_mm'=>'壁厚'
    }.freeze
    STRINGS = %w[start_mm end_mm bay_lengths member_overrides project_parameters topology_changes shape_json type tile_detail opening].freeze
    ROOT_KEYS = %w[bay_lengths depth_mm column_height_mm rise_mm member_overrides project_parameters topology_changes].freeze

    def id(family)
      family == 'root' ? ROOT : "alma.timber.generic.#{family}"
    end

    def schema(family)
      keys = family == 'root' ? ROOT_KEYS : FAMILIES.fetch(family).last
      keys.to_h do |key|
        label = LABELS.fetch(key)
        spec = if STRINGS.include?(key)
                 {'type'=>'string','label'=>label}
               elsif key == 'bars'
                 {'type'=>'integer','minimum'=>1,'maximum'=>16,'label'=>label,'unit'=>'count'}
               else
                 unit = key.end_with?('_deg') ? 'degrees' : 'mm'
                 {'type'=>'number','unit'=>unit,'label'=>label + (unit == 'mm' ? '（mm）' : '（°）')}
               end
        [key,spec]
      end
    end

    def defaults(family, values, source)
      defaults = case family
      when 'beam_purlin' then {'width_mm'=>120,'height_mm'=>180}
      when 'joinery_panel'
        {'thickness_mm'=>70,'base_mm'=>800,'frame_width_mm'=>55}.merge(
          values['type']=='double_board_door' ? {'open_angle_deg'=>70} : {'bars'=>6})
      when 'rail_seat'
        values['type']=='rail' ? {'depth_mm'=>60,'thickness_mm'=>50} : {'depth_mm'=>380,'thickness_mm'=>50}
      when 'enclosure_opening'
        opening=values.fetch('opening','none')
        fields={'opening'=>opening}
        if opening!='none'
          fields['opening_width_mm']=[1800,values.fetch('width_mm')-300].min
          fields['opening_height_mm']=2100 if opening=='rectangle'
          fields['opening_base_mm']=100
        end
        fields
      when 'site_piece' then values['type']=='planter' ? {'wall_mm'=>80} : {}
      when 'explicit_geometry' then {'shape_json'=>JSON.generate(source.fetch('shape'))}
      else {}
      end
      defaults.merge(values).select { |key,_| FAMILIES.fetch(family).last.include?(key) }
    end

    def member_params(task, recipe, slot)
      id, family = slot.values_at('id','family')
      source = task.fetch('assembly').fetch('assemblies').find { |p| p['id']==id }
      values = slot.fetch('parameters')
      if family=='eave_unit'
        roof = recipe.fetch('native_slots').find { |p| p['family']=='roof_unit' }
        values = roof.fetch('parameters')
      end
      fields = defaults(family,values,source)
      fields['tile_detail'] ||= task.dig('assembly','representation','tile_detail') || 'surface' if family=='roof_unit'
      fields.delete('width_mm') if %w[enclosure_opening joinery_panel].include?(family) && source.dig('parameters','segment_id')
      if family == 'explicit_geometry'
        fields={'shape_json'=>JSON.generate(source.fetch('shape'))}
      end
      fields.transform_values { |v| v.is_a?(Array) ? JSON.generate(v) : v }
    end

    def aliases(task)
      asm, params = task.values_at('assembly','parameters')
      layout=asm.fetch('layout')
      map={'bay_lengths'=>layout['x_bays_parameter'] || layout.dig('segments',0,'bay_lengths_parameter'),
           'depth_mm'=>layout['depth_parameter'] || layout['width_parameter']}
      %w[column_height_mm rise_mm].each do |field|
        part=asm.fetch('assemblies').find { |p| asm.dig('parameter_bindings',p['id'],field) }
        map[field]=asm.dig('parameter_bindings',part['id'],field) if part
      end
      map.select { |_,k| k && params.key?(k) }
    end

    def in_source_units(task,key,value,reverse:false)
      return value unless task.dig('assembly','parameter_units',key)=='fen'
      factor=task.fetch('parameters').fetch('fen_mm')
      value.is_a?(Array) ? value.map { |v| reverse ? v/factor.to_f : v*factor } : reverse ? value/factor.to_f : value*factor
    end

    def root_params(task)
      design=task.fetch('parameters')
      map=aliases(task)
      result=map.to_h do |name,k|
        value=in_source_units(task,k,design.fetch(k))
        [name,value.is_a?(Array) ? JSON.generate(value) : value]
      end
      extra=design.reject { |k,_| map.value?(k) }
      result['project_parameters']=JSON.generate(extra) unless extra.empty?
      result['member_overrides']='{}'
      result['topology_changes']='[]' if map.key?('bay_lengths')
      result
    end
  end
end
