# frozen_string_literal: true

module AlmaSketchupMCP
  DESKTOP_2027_OPS = %w[hatch_define hatch_update hatch_assign hatch_remove crs_set crs_clear entities_copy].freeze
  CRS_TEXT_FIELDS = %w[name description geodetic_datum map_projection map_zone vertical_datum tgl_id calibration_file_name].freeze
  CRS_NUMERIC_FIELDS = %w[eastings northings height scale].freeze

  def desktop_2027_capabilities(model)
    { 'hatch_patterns' => !!model&.respond_to?(:hatch_patterns), 'crs' => !!model&.respond_to?(:crs_location=),
      'entities_copy' => !!model&.entities&.respond_to?(:add_copy), 'collection_bounds' => !!model&.entities&.respond_to?(:bounds) }
  end

  def desktop_require!(model, feature)
    return if desktop_2027_capabilities(model)[feature]
    raise QueueGuardError.new('OPERATION_NOT_ALLOWED', "#{feature} requires SketchUp 2027+. Host: #{Sketchup.version}.",
                              { 'required_feature' => feature, 'host_version' => Sketchup.version.to_s })
  end

  def desktop_feature_for(op)
    return 'hatch_patterns' if op.start_with?('hatch_')
    op == 'entities_copy' ? 'entities_copy' : 'crs'
  end

  def desktop_object(value, fields, label)
    raise "#{label} must be an object" unless value.is_a?(Hash)
    unknown = value.keys - fields
    raise "#{label}: unknown fields #{unknown.join(', ')}" unless unknown.empty?
    value
  end

  def desktop_number(value, label)
    raise "#{label} must be a finite number" unless value.is_a?(Numeric) && value.finite?
    value.to_f
  end

  def desktop_list(value, label, max)
    raise "#{label} must be an array of at most #{max} items" unless value.is_a?(Array) && value.size <= max
    value
  end

  # A PID path always starts at this model. A logical ID is matched at the root only.
  def desktop_entity_path(model, ref)
    ref = non_empty_string(ref, 'entity reference')
    if ref.start_with?('pid:')
      raise 'Invalid canonical persistent ID path' unless /\Apid:[1-9]\d*(?:\.[1-9]\d*)*\z/.match?(ref)
      path = model.instance_path_from_pid_path(ref.delete_prefix('pid:'))
      raise "Missing entity #{ref}" unless path && path.valid?
      path.to_a
    else
      matches = model.entities.select { |e| entity_id(e) == ref }
      raise "Expected one root entity with ID #{ref}, found #{matches.length}" unless matches.size == 1
      matches
    end
  end

  def desktop_check_editable_path!(path, include_leaf_definition: false)
    path.each { |e| assert_reference_entity_access!(e, 'desktop 2027') }
    (include_leaf_definition ? path : path[0...-1]).each do |e|
      d = e.definition
      raise 'Cannot edit generated procedure output or a Live Component' if
        (d.respond_to?(:procedural?) && d.procedural?) || (d.respond_to?(:live_component?) && d.live_component?)
      raise 'Destination has a shared definition. Make the chosen occurrence unique before editing.' if d.instances.size > 1
    end
  end

  def desktop_hatch_data(pattern)
    return nil unless pattern
    color = pattern.fill_color
    { 'name' => (pattern.name if pattern.respond_to?(:name)), 'color' => format('#%02x%02x%02x', color.red, color.green, color.blue),
      'uv_scale' => pattern.uv_scale, 'rotation_degrees' => pattern.rotation_angle,
      'pattern_file' => pattern.fill_pattern_file_name, 'texture_file' => pattern.fill_texture_file_name }.compact
  end

  def desktop_hatch_target(model, target, writing: false)
    desktop_object(target, %w[kind ref], 'hatch target')
    case target.fetch('kind')
    when 'default'
      raise 'default hatch does not take a ref' if target.key?('ref')
      model.rendering_options
    when 'material'
      name = non_empty_string(target.fetch('ref'), 'material name')
      model.materials[name] || raise("Material not found: #{name}")
    when 'entity'
      path = desktop_entity_path(model, target.fetch('ref'))
      desktop_check_editable_path!(path) if writing
      entity = path.last
      raise 'Hatch requires a group, component instance or section plane' unless entity.respond_to?(:hatch_pattern=)
      entity
    else
      raise 'hatch target kind must be default, material or entity'
    end
  end

  def desktop_hatch_properties(pattern, fields)
    desktop_object(fields, %w[name color uv_scale rotation_degrees pattern_file texture_file], 'hatch properties')
    pattern.name = non_empty_string(fields['name'], 'hatch name') if fields.key?('name')
    pattern.fill_color = sketchup_color(color_hex(fields['color'], 'hatch color')) if fields.key?('color')
    if fields.key?('uv_scale')
      scale = desktop_list(fields['uv_scale'], 'uv_scale', 2).map { |n| desktop_number(n, 'uv_scale') }
      raise 'uv_scale requires two positive numbers' unless scale.size == 2 && scale.all?(&:positive?)
      pattern.set_uv_scale(*scale)
    end
    pattern.rotation_angle = desktop_number(fields['rotation_degrees'], 'rotation_degrees') if fields.key?('rotation_degrees')
    if fields.key?('pattern_file')
      path = fields['pattern_file']
      path.nil? ? pattern.clear_fill_pattern : pattern.set_fill_pattern_from_file(non_empty_string(path, 'pattern_file'))
    end
    return unless fields.key?('texture_file')
    path = fields['texture_file']
    if path.nil?
      pattern.clear_fill_texture
    else
      non_empty_string(path, 'texture_file')
      pattern.set_fill_texture_image_and_file_name(Sketchup::ImageRep.new(path), path)
    end
  end

  def desktop_crs_data(location)
    return nil unless location
    data = (CRS_TEXT_FIELDS + CRS_NUMERIC_FIELDS).to_h { |key| [key, location.public_send(key)] }
    unit = location.map_unit
    data.merge('x_axis' => [location.x_axis.x, location.x_axis.y], 'map_unit' => unit && { 'name' => unit.name, 'conversion' => unit.conversion })
  end

  def desktop_set_crs(model, fields)
    desktop_object(fields, CRS_TEXT_FIELDS + CRS_NUMERIC_FIELDS + %w[x_axis map_unit], 'CRS location')
    raise 'Provide at least one CRS field' if fields.empty?
    loc = model.crs_location || Sketchup::CRSLocation.new
    fields.each do |key, value|
      case key
      when *CRS_TEXT_FIELDS
        raise "#{key} requires text" unless value.is_a?(String) || (value.nil? && key != 'name')
      when *CRS_NUMERIC_FIELDS
        value = desktop_number(value, key)
      when 'x_axis'
        axis = desktop_list(value, key, 2).map { |n| desktop_number(n, key) }
        raise 'x_axis needs two coordinates specifying a direction' unless axis.size == 2 && axis.any?(&:nonzero?)
        value = Geom::Vector2d.new(*axis)
      when 'map_unit'
        unless value.nil?
          desktop_object(value, %w[name conversion], 'map_unit')
          value = Sketchup::CRSMapUnit.new(non_empty_string(value.fetch('name'), 'map unit name'), desktop_number(value.fetch('conversion'), 'meters per unit'))
        end
      end
      loc.public_send("#{key}=", value)
    end
    raise 'Setting a model CRS requires its Trimble geodetic library tgl_id' if loc.tgl_id.to_s.empty?
    model.crs_location = loc
    desktop_crs_data(model.crs_location)
  end

  def desktop_collection(model, selector, writing: false)
    desktop_object(selector, %w[ref scope], 'collection')
    scope = selector.fetch('scope')
    if scope == 'model'
      raise 'A model collection does not take an entity ref' if selector.key?('ref')
      return model.entities
    end
    raise 'collection scope must be model, output or control' unless %w[output control].include?(scope)
    path = desktop_entity_path(model, selector.fetch('ref'))
    target = path.last
    raise 'Collection must belong to a component instance or group' unless target.respond_to?(:definition)
    definition = target.definition
    if scope == 'control'
      raise 'Target has no procedural control entities' unless definition.procedural?
      if writing
        desktop_check_editable_path!(path)
        raise 'Cannot edit shared procedural controls. Make the chosen occurrence unique first.' if definition.instances.size > 1
        # Check before add_copy, which can itself invalidate generated geometry.
        # Unknown procedures and registered families have no built-in baseline.
        native_procedure_assert_target!(target, 'entities_copy')
        type = native_procedure_type(definition)
        raise 'Control copy requires a managed built-in procedure with output protection' unless NATIVE_PROCEDURE_TYPES.key?(type)
        native_procedure_assert_preserved_output!(definition, type)
        yield "pid:#{path.map { |item| entity_persistent_id(item) }.join('.')}"
      end
      return definition.control_entities
    end
    desktop_check_editable_path!(path, include_leaf_definition: true) if writing
    definition.entities
  end

  def desktop_copy(model, op)
    sources = desktop_list(op.fetch('source_refs'), 'source_refs', 1024).map { |ref| desktop_entity_path(model, ref).last }
    raise 'Specify one or more distinct sources' if sources.empty? || sources.uniq.size != sources.size
    raise 'Copy sources must share a parent' unless sources.map(&:parent).uniq.one?
    control_path = nil
    target = desktop_collection(model, op.fetch('destination'), writing: true) { |path| control_path = path }
    raise 'Use either translate_mm or matrix' if op.key?('translate_mm') && op.key?('matrix')
    transform = if op.key?('matrix')
                  Geom::Transformation.new(transform_matrix(op, 'entities_copy'))
                else
                  xyz = vector(op.fetch('translate_mm', [0, 0, 0]), 'translate_mm')
                  Geom::Transformation.translation(xyz.map { |v| mm_to_model_units(v) })
                end
    copies = target.add_copy(sources, transform: transform)
    # The native copier also duplicates attribute dictionaries. Give new instances
    # their own identity so old references continue to resolve to the originals.
    copies.each do |e|
      next if sources.include?(e) || !entity_id(e)
      e.delete_attribute('AlmaSketchupMCP', 'adopted_id')
      e.set_attribute('AlmaSketchupMCP', 'id', "copied-#{e.persistent_id}")
    end
    result = { 'copied_persistent_ids' => copies.map { |e| e.persistent_id.to_s } }
    if control_path
      # Use the same bounds, guard, readback and baseline refresh as an explicit
      # recompute, in this transaction. Keep the receipt on the copy operation.
      receipts = []
      apply_native_procedure(model, { 'op' => 'native_procedure_recompute',
        'entity_path' => control_path, 'instance_policy' => 'single' }, results: receipts)
      result['output_edit_guard'] = receipts.fetch(0).fetch('native_procedure').fetch('output_edit_guard')
    end
    result
  end

  def desktop_apply(model, op)
    name = op.fetch('op')
    result = case name
             when 'crs_set' then desktop_set_crs(model, op.fetch('location'))
             when 'crs_clear' then model.crs_location = nil
             when 'entities_copy' then desktop_copy(model, op)
             else
               patterns = model.hatch_patterns
               ref = op.fetch('name') unless name == 'hatch_assign'
               case name
               when 'hatch_define'
                 raise "Hatch already exists: #{ref}" if patterns[ref]
                 pattern = patterns.add(non_empty_string(ref, 'hatch name'), non_empty_string(op.fetch('path'), 'SKH source'))
                 desktop_hatch_properties(pattern, op.fetch('properties', {}))
                 desktop_hatch_data(pattern)
               when 'hatch_update'
                 pattern = patterns[ref] || raise("Missing hatch: #{ref}")
                 desktop_hatch_properties(pattern, op.fetch('properties'))
                 desktop_hatch_data(pattern)
               when 'hatch_assign'
                 ref = op.fetch('pattern')
                 pattern = ref.nil? ? nil : (patterns[non_empty_string(ref, 'pattern')] || raise("Missing hatch: #{ref}"))
                 target = desktop_hatch_target(model, op.fetch('target'), writing: true)
                 target.hatch_pattern = pattern
                 desktop_hatch_data(target.hatch_pattern)
               when 'hatch_remove'
                 raise "Missing hatch: #{ref}" unless patterns[ref]
                 raise "Could not remove hatch: #{ref}" unless patterns.remove(patterns[ref])
                 { 'removed' => ref }
               else raise "Unknown desktop 2027 operation #{name}"
               end
             end
    { 'op' => name, 'result' => result }
  end

  def desktop_readback(model, query)
    desktop_object(query, %w[hatch_targets collections procedure_definition_ids], 'desktop_2027')
    caps = desktop_2027_capabilities(model)
    result = { 'capabilities' => caps }
    if caps['hatch_patterns']
      result['hatch_patterns'] = model.hatch_patterns.map { |p| desktop_hatch_data(p) }
      result['default_hatch'] = desktop_hatch_data(model.rendering_options.hatch_pattern)
    end
    if caps['crs']
      result['crs_location'] = desktop_crs_data(model.crs_location)
      result['georeferenced'] = model.georeferenced?
    end
    result['hatch_targets'] = desktop_list(query.fetch('hatch_targets', []), 'hatch_targets', 256).map do |target|
      desktop_require!(model, 'hatch_patterns')
      { 'target' => target, 'pattern' => desktop_hatch_data(desktop_hatch_target(model, target).hatch_pattern) }
    end
    if query.key?('procedure_definition_ids')
      ids = desktop_list(query['procedure_definition_ids'], 'procedure_definition_ids', 16)
      unless ids.all? { |id| id.is_a?(String) && id.match?(/\A[1-9]\d*\z/) } && ids.uniq.size == ids.size
        raise 'procedure_definition_ids must contain distinct positive persistent ID strings'
      end
      unless native_procedure_capabilities['api_available']
        raise QueueGuardError.new('OPERATION_NOT_ALLOWED', 'Procedure inspection requires SketchUp 2027+.',
                                  { 'required_feature' => 'native_procedures', 'host_version' => Sketchup.version.to_s })
      end
      requested = ids.to_h { |id| [id, nil] }
      model.definitions.each do |definition|
        id = entity_persistent_id(definition)
        requested[id] = definition if requested.key?(id)
      end
      result['procedure_definitions'] = ids.map do |id|
        definition = requested[id] || raise("Unknown procedure definition persistent ID #{id}")
        { 'definition_persistent_id' => id, 'definition_name' => definition.name,
          'native_procedure' => native_procedure_snapshot(definition) }
      end
    end
    result['collections'] = desktop_list(query.fetch('collections', []), 'collections', 256).map do |selector|
      desktop_require!(model, 'collection_bounds')
      entities = desktop_collection(model, selector)
      box = entities.bounds
      { 'collection' => selector, 'coordinate_space' => 'collection_local', 'units' => 'mm',
        'count' => entities.length, 'bounds' => box.valid? ? bounds_hash(box) : nil }
    end
    result
  end
end
