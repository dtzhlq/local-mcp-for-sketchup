# frozen_string_literal: true

require 'tmpdir'

module AlmaSketchupMCP
  extend self

  MODEL_REVISION_STRATEGY = 'definition-merkle.v2'.freeze
  MODEL_REVISION_UNIQUE_ENTITY_LIMIT = 1_000_000
  MODEL_REVISION_SAFE_INTEGER_MAX = 9_007_199_254_740_991
  MODEL_REVISION_NATIVE_OUTPUT_LINEAR_DIGITS = 14
  MODEL_REVISION_POINT_KEY_LIMIT = 512

  def session_model_revision(model, model_snapshot = nil)
    session_model_revision_report(model, model_snapshot)['model_revision']
  end

  def session_model_revision_report(model, model_snapshot = nil, merkle_graph: nil, pre_desktop: false)
    model_snapshot ||= snapshot(model, include_detail_evidence: false, native_detail: :revision)
    graph = merkle_graph || model_revision_merkle_graph(model, model_snapshot)
    source = {
      'strategy' => MODEL_REVISION_STRATEGY,
      'root_digest' => graph['root_digest'],
      'logical_occurrences' => graph['logical_occurrences'],
      'unique_entities' => graph['unique_entities'],
      'reachable_definitions' => graph['reachable_definitions'],
      'complete' => graph['complete'],
      'blockers' => graph['blockers'],
      'totals' => model_snapshot['totals'],
      'materials' => model_snapshot['materials'],
      'native_appearance' => model_snapshot['native_appearance'],
      'tags' => model_snapshot['tags'],
      'scenes' => model_snapshot['scenes'],
      'section_planes' => model_snapshot['section_planes'],
      'classification_schemas' => model_snapshot['classification_schemas'],
      # Native controls and parameters are already hashed canonically by the
      # reachable definition Merkle graph. Their bounded display summaries
      # retain enumeration order and must not reintroduce save/reopen drift.
      'component_definition_summaries' => model_snapshot['component_definition_summaries']&.map do |summary|
        summary.reject { |key, _| key == 'native_procedure' }
      end,
      'image_references' => model_snapshot['image_references']
    }
    legacy_revision = nil
    if model.respond_to?(:hatch_patterns) || model.respond_to?(:crs_location)
      begin
        legacy_revision = "sha256:#{Digest::SHA256.hexdigest(revision_json(source))}" if pre_desktop && graph['complete']
        source['desktop_2027'] = revision_desktop_resources(model)
      rescue StandardError
        graph = graph.merge('complete' => false, 'blockers' => (graph.fetch('blockers') + ['desktop_2027_resources_unavailable']).uniq.sort)
        source.merge!('complete' => false, 'blockers' => graph['blockers'])
      end
    end
    logical_occurrences = graph['logical_occurrences']
    {
      'model_revision' => "sha256:#{Digest::SHA256.hexdigest(revision_json(source))}",
      'pre_desktop_revision' => graph['complete'] ? legacy_revision : nil,
      'geometry_digest' => graph['complete'] ? graph['root_digest'] : nil,
      'strategy' => MODEL_REVISION_STRATEGY,
      'complete' => graph['complete'],
      'recursive_total_seen' => logical_occurrences,
      'recursive_indexed' => graph['complete'] ? logical_occurrences : [graph['unique_entities'], logical_occurrences].min,
      'unique_entities' => graph['unique_entities'],
      'reachable_definitions' => graph['reachable_definitions'],
      'blockers' => graph['blockers']
    }
  end

  def model_revision_merkle_graph(model, model_snapshot = nil, unique_entity_limit: MODEL_REVISION_UNIQUE_ENTITY_LIMIT)
    model_snapshot ||= snapshot(model, include_detail_evidence: false, native_detail: :revision)
    limit = unique_entity_limit.to_i
    raise 'model revision unique entity limit must be positive' unless limit.positive?

    state = {
      'unique_entity_limit' => limit,
      'unique_entities' => 0,
      'reachable_definitions' => 0,
      'definition_reports' => {},
      'definition_keys_by_object' => {},
      'definition_objects_by_key' => {},
      'has_hatches' => model.respond_to?(:hatch_patterns),
      'classification_schemas' => model_snapshot['classification_schemas'] || [],
      'native_classification_by_definition' => {},
      'complete' => true,
      'blockers' => []
    }
    root = revision_entities_report(model.entities, state, [])
    {
      'strategy' => MODEL_REVISION_STRATEGY,
      'root_digest' => root['digest'],
      'definition_reports' => state['definition_reports'],
      'logical_occurrences' => root['expanded_count'],
      'unique_entities' => state['unique_entities'],
      'reachable_definitions' => state['reachable_definitions'],
      'complete' => state['complete'] == true,
      'blockers' => state['blockers'].uniq.sort
    }
  end

  def revision_entities_report(entities, state, definition_stack, native_procedure_output: false)
    entries = []
    planes = []
    check_planes = state['has_hatches'] && defined?(Sketchup::SectionPlane)
    entities.each do |entity|
      if selectable_entity?(entity)
        entries << [revision_entity_sort_key(entity), entity]
      elsif check_planes && entity.is_a?(Sketchup::SectionPlane)
        planes << entity
      end
    end
    entries.sort_by!(&:first)
    point_keys = state['point_sort_keys'] ||= {}
    entry_digest = Digest::SHA256.new
    hashed_entries = 0
    expanded_count = 0
    previous_key = nil
    entries.each do |sort_key, entity|
      identity_kind, identity_value = sort_key
      mark_revision_incomplete(state, 'entity_identity_unavailable') if identity_kind == 'unavailable'
      if identity_kind != 'unavailable' && previous_key && identity_kind == previous_key[0] && identity_value == previous_key[1]
        mark_revision_incomplete(state, 'duplicate_entity_identity')
      end
      previous_key = sort_key
      child_report = revision_child_definition_report(entity, state, definition_stack)
      expanded_count = safe_revision_count_add(expanded_count, 1, state)
      expanded_count = safe_revision_count_add(expanded_count, child_report ? child_report['expanded_count'] : 0, state)
      state['unique_entities'] += 1
      if state['unique_entities'] > state['unique_entity_limit']
        mark_revision_incomplete(state, 'unique_entity_limit_exceeded')
        next
      end

      payload = revision_entity_payload(entity, child_report, sort_key, point_keys)
      if state['has_hatches'] && entity.respond_to?(:hatch_pattern)
        pattern = entity.hatch_pattern
        payload['hatch_pattern'] = pattern.name if pattern
      end
      if native_procedure_output && (entity.is_a?(Sketchup::ComponentInstance) || entity.is_a?(Sketchup::Group))
        payload['local_transformation'] = revision_native_output_linear_transformation(payload['local_transformation'])
      end
      # Each sort key and digest consists exclusively of strings.
      entry_digest.update(JSON.generate([
        sort_key,
        Digest::SHA256.hexdigest(revision_json(payload))
      ]))
      entry_digest.update("\n")
      hashed_entries += 1
    end
    digest_source = {
      'entries_digest' => "sha256:#{entry_digest.hexdigest}",
      'entry_count' => entries.length,
      'hashed_entry_count' => hashed_entries,
      'complete' => state['complete'] == true
    }
    unless planes.empty?
      # Section planes are not part of the face/edge/instance occurrence index.
      # Capture assignments in every reachable collection without adding a
      # section plane to visible geometry totals.
      assignments = planes.each_with_object([]) do |plane, result|
        pattern = plane.hatch_pattern
        next unless pattern

        id = entity_persistent_id(plane)
        mark_revision_incomplete(state, 'section_hatch_identity_unavailable') if id.to_s.empty?
        result << [id.to_s, pattern.name]
      end
      digest_source['section_hatches'] = assignments.sort unless assignments.empty?
    end
    {
      'digest' => "sha256:#{Digest::SHA256.hexdigest(revision_json(digest_source))}",
      'expanded_count' => expanded_count
    }
  end

  def revision_child_definition_report(entity, state, definition_stack)
    return nil unless entity.is_a?(Sketchup::Group) || entity.is_a?(Sketchup::ComponentInstance)
    return nil unless entity.respond_to?(:definition) && entity.definition

    revision_definition_report(entity.definition, state, definition_stack)
  end

  def revision_definition_report(definition, state, definition_stack)
    key = revision_definition_key(definition, state)
    cached = state['definition_reports'][key]
    return cached if cached

    if definition_stack.include?(key)
      mark_revision_incomplete(state, 'recursive_definition_cycle')
      return {
        'key' => key,
        'digest' => "sha256:#{Digest::SHA256.hexdigest(revision_json({ 'cycle' => key }))}",
        'expanded_count' => 0
      }
    end

    state['reachable_definitions'] += 1
    native_output = definition.respond_to?(:procedural?) && definition.procedural? &&
      respond_to?(:native_procedure_type) && !native_procedure_type(definition).nil?
    entities_report = revision_entities_report(definition.entities, state, definition_stack + [key], native_procedure_output: native_output)
    native_classification = state['native_classification_by_definition'][definition.object_id] ||=
      native_definition_classification_summary(definition, state['classification_schemas'])
    payload = {
      'key' => key,
      'name' => definition.respond_to?(:name) ? definition.name.to_s : nil,
      'persistent_id' => entity_persistent_id(definition),
      'native_classification' => native_classification,
      'entities_digest' => entities_report['digest'],
      'expanded_entity_count' => entities_report['expanded_count']
    }
    if definition.respond_to?(:procedural?) && definition.procedural?
      begin
        # Native input geometry is stored separately from regenerated output.
        # Hash both without counting controls as visible logical occurrences.
        controls = revision_entities_report(definition.control_entities, state, definition_stack + [key])
        payload['native_procedure'] = {
          'parameters' => definition.get_procedure_parameters,
          'type_marker' => definition.respond_to?(:get_attribute) ? definition.get_attribute('AlmaSketchupMCP', 'native_procedure_type') : nil,
          'control_entities_digest' => controls['digest']
        }
        if definition.respond_to?(:get_attribute)
          version = definition.get_attribute('AlmaSketchupMCP', 'native_procedure_version')
          payload['native_procedure']['registered_version'] = version unless version.nil?
        end
      rescue StandardError
        mark_revision_incomplete(state, 'native_procedure_inputs_unavailable')
        payload['native_procedure'] = { 'complete' => false }
      end
    end
    report = {
      'key' => key,
      'digest' => "sha256:#{Digest::SHA256.hexdigest(revision_json(payload))}",
      'expanded_count' => entities_report['expanded_count']
    }
    state['definition_reports'][key] = report
    report
  end

  def revision_definition_key(definition, state)
    cached = state['definition_keys_by_object'][definition.object_id]
    return cached if cached

    persistent_id = entity_persistent_id(definition).to_s
    reference = entity_id(definition).to_s
    key = if !persistent_id.empty?
            "persistent_id:#{persistent_id}"
          elsif !reference.empty?
            "reference:#{reference}"
          else
            mark_revision_incomplete(state, 'definition_identity_unavailable')
            "runtime:#{definition.object_id}"
          end
    existing_object = state['definition_objects_by_key'][key]
    if existing_object && existing_object != definition.object_id
      mark_revision_incomplete(state, 'duplicate_definition_identity')
    else
      state['definition_objects_by_key'][key] = definition.object_id
    end
    state['definition_keys_by_object'][definition.object_id] = key
  end

  def revision_entity_payload(entity, child_report, sort_key = revision_entity_sort_key(entity), point_keys = {})
    identity_kind, identity_value, entity_type, name = sort_key
    {
      'version' => 'model-revision-entity.v2',
      'entity_type' => entity_type,
      'stable_identity' => {
        'kind' => identity_kind,
        'value' => identity_value
      },
      'persistent_id' => identity_kind == 'persistent_id' ? identity_value : entity_persistent_id(entity),
      'reference' => identity_kind == 'reference' ? identity_value : entity_id(entity),
      'name' => entity.respond_to?(:name) ? name : nil,
      'visible' => entity.respond_to?(:hidden?) ? !entity.hidden? : true,
      'locked' => entity.respond_to?(:locked?) ? entity.locked? : false,
      'material' => revision_material_name(entity, :material),
      'back_material' => entity.is_a?(Sketchup::Face) ? revision_material_name(entity, :back_material) : nil,
      'tag' => entity_tag_name(entity),
      'classification' => entity_classification(entity),
      'attributes' => entity_attributes(entity),
      'texture_transform' => entity_texture_transform(entity),
      'face_uvs' => entity_face_uvs(entity),
      'object_transform' => entity_object_transform(entity),
      'features' => entity_features(entity),
      'local_transformation' => revision_local_transformation(entity),
      'geometry' => revision_geometry_summary(entity, point_keys),
      'child_definition_key' => child_report && child_report['key'],
      'child_definition_digest' => child_report && child_report['digest']
    }
  end

  def revision_entity_sort_key(entity)
    identity_kind, identity_value = revision_stable_entity_identity(entity)
    [
      identity_kind,
      identity_value,
      revision_entity_type(entity),
      entity.respond_to?(:name) ? entity.name.to_s : ''
    ]
  end

  def revision_stable_entity_identity(entity)
    persistent_id = entity_persistent_id(entity).to_s
    return ['persistent_id', persistent_id] unless persistent_id.empty?

    reference = entity_id(entity).to_s
    return ['reference', reference] unless reference.empty?

    ['unavailable', '']
  end

  def revision_entity_type(entity)
    return 'group' if entity.is_a?(Sketchup::Group)
    return 'component_instance' if entity.is_a?(Sketchup::ComponentInstance)
    return 'face' if entity.is_a?(Sketchup::Face)

    'edge'
  end

  def revision_geometry_summary(entity, point_keys = {})
    summary = occurrence_geometry_summary(entity)
    return nil unless summary.is_a?(Hash)

    revision_canonical_geometry_summary(summary, point_keys)
  end

  def revision_canonical_geometry_summary(summary, point_keys = {})
    canonical = summary.dup
    case canonical['type']
    when 'face'
      canonical['outer_loop'] = revision_canonical_ring(canonical['outer_loop'], point_keys)
      canonical['holes'] = Array(canonical['holes'])
        .map { |ring| revision_canonical_ring(ring, point_keys) }
        .sort_by { |ring| JSON.generate(ring) }
    when 'edge'
      endpoints = Array(canonical['endpoints']).map { |point| revision_canonical_value(point) }
      if endpoints.length == 2
        endpoints.reverse! if revision_point_sort_key(endpoints[1], point_keys) < revision_point_sort_key(endpoints[0], point_keys)
      else
        endpoints.sort_by! { |point| revision_point_sort_key(point, point_keys) }
      end
      canonical['endpoints'] = endpoints
    end
    canonical
  end

  # SketchUp may choose a different loop start vertex or edge direction after
  # save/reopen. A face reversal still changes its normal, which is hashed
  # separately; this normalization removes only representation-order drift.
  def revision_canonical_ring(points, point_keys = {})
    normalized = Array(points).map { |point| revision_canonical_value(point) }
    return normalized if normalized.length < 2

    # The rotations and reversals of a triangle cover all six permutations.
    # Complete JSON arrays cannot be prefixes of one another.
    if normalized.length == 3 && normalized.all? { |point| point.is_a?(Array) }
      return normalized.sort_by! { |point| revision_point_sort_key(point, point_keys) }
    end

    candidates = []
    # The first point determines the lexicographic minimum unless tied. Avoid
    # serializing every full rotation of a large loop just to find that point.
    ordering = normalized.map { |point| revision_point_sort_key(point, point_keys) }
    first_key = ordering.min
    reversed = normalized.reverse
    ordering.each_with_index do |key, offset|
      next unless key == first_key
      candidates << normalized.rotate(offset)
      candidates << reversed.rotate(normalized.length - offset - 1)
    end
    candidates.min_by { |candidate| JSON.generate(candidate) }
  end

  def revision_point_sort_key(point, keys)
    # Adjacent faces and edges often sort the same native XYZ coordinates.
    # Keep only their JSON sort keys for this traversal; never cache geometry.
    return JSON.generate(point) unless point.instance_of?(Array) && point.length == 3 &&
      point.all? { |value| value.is_a?(Integer) || value.instance_of?(Float) }

    keys.fetch(point) do
      keys.clear if keys.length >= MODEL_REVISION_POINT_KEY_LIMIT
      keys[point] = JSON.generate(point)
    end
  end

  def revision_json(value)
    JSON.generate(revision_canonical_value(value))
  end

  def revision_canonical_value(value)
    case value
    when Hash
      # The fixed snapshot fields and ordinary string-key dictionaries cannot
      # collide on key normalization. Avoid allocating a pair for every field
      # of every face and edge on the common path.
      keys = value.keys
      if keys.all? { |key| key.is_a?(String) }
        return keys.sort!.each_with_object({}) { |key, result| result[key] = revision_canonical_value(value[key]) }
      end
      pairs = value.map { |key, child| [key.to_s, revision_canonical_value(child)] }
      # Normal native dictionaries have unique string keys. Serializing every
      # subtree as a secondary sort key was redundant for that common case.
      duplicate_keys = pairs.map(&:first).uniq.length != pairs.length
      if duplicate_keys
        pairs.sort_by! { |key, child| [key, JSON.generate(child)] }
        { '$pairs' => pairs }
      else
        pairs.sort_by!(&:first)
        pairs.each_with_object({}) { |(key, child), result| result[key] = child }
      end
    when Array
      value.map { |child| revision_canonical_value(child) }
    when Numeric
      # SketchUp save/reopen can flip the sign bit of an exact zero in a
      # transformation. JSON distinguishes -0.0 from 0.0 although they denote
      # the same coordinate. Normalize only floating zero; preserve every
      # nonzero bit and retain the existing Integer/Float serialization types.
      if value.is_a?(Float) && value.zero?
        0.0
      else
        value.respond_to?(:finite?) && !value.finite? ? value.to_s : value
      end
    when Time
      value.utc.iso8601(6)
    when NilClass, String, TrueClass, FalseClass
      value
    else
      value.to_s
    end
  end

  def revision_local_transformation(entity)
    return nil unless entity.respond_to?(:transformation) && entity.transformation

    entity.transformation.to_a.map { |value| value.is_a?(Numeric) && value.finite? ? value : value.to_s }
  end

  # Native Copy Along output can normalize its orthogonal basis by 1–2 ULPs on
  # cold reopen. For directly generated instances of bridge-identified native
  # procedures only, round the nine linear coefficients to 14 decimal places.
  # This defines a <=5e-15 absolute coefficient rounding error. Translation,
  # ordinary instances, controls and parameters retain their existing precision.
  # Do not move this rule into general numeric or transformation normalization.
  def revision_native_output_linear_transformation(matrix)
    return matrix unless matrix.is_a?(Array) && matrix.length == 16

    normalized = matrix.dup
    [0, 1, 2, 4, 5, 6, 8, 9, 10].each do |index|
      value = normalized[index]
      normalized[index] = value.round(MODEL_REVISION_NATIVE_OUTPUT_LINEAR_DIGITS) if value.is_a?(Float) && value.finite?
    end
    normalized
  end

  def revision_material_name(entity, method_name)
    return nil unless entity.respond_to?(method_name)

    material = entity.public_send(method_name)
    material && material.respond_to?(:name) ? material.name.to_s : nil
  end

  def revision_desktop_resources(model)
    data = {}
    if model.respond_to?(:crs_location)
      data['crs'] = desktop_crs_data(model.crs_location)
      data['georeferenced'] = model.georeferenced?
    end
    return data unless model.respond_to?(:hatch_patterns)

    data['patterns'] = model.hatch_patterns.map { |pattern| revision_hatch_content(pattern) }.sort_by { |item| item.fetch('name') }
    data['default_hatch'] = revision_hatch_content(model.rendering_options.hatch_pattern)
    data['material_hatches'] = model.materials.each_with_object([]) do |material, assignments|
      pattern = material.hatch_pattern
      assignments << [material.name, pattern.name] if pattern
    end.sort
    data
  end

  def revision_hatch_content(pattern)
    return nil unless pattern
    content = desktop_hatch_data(pattern)
    content['alpha'] = pattern.fill_color.alpha
    image = pattern.fill_texture_image
    if image
      content['texture_digest'] = [image.width, image.height, image.bits_per_pixel, Digest::SHA256.hexdigest(image.data)]
    end
    unless content['pattern_file'].to_s.empty?
      # The path may refer to the author's machine. Hash the definition
      # embedded in the model, even if a different pattern now has that path.
      content['pattern_sha256'] = Dir.mktmpdir('alma-hatch-revision-') do |dir|
        file = File.join(dir, 'pattern.pat')
        pattern.save_fill_pattern_to_file(file)
        Digest::SHA256.file(file).hexdigest
      end
    end
    content
  end

  def safe_revision_count_add(left, right, state)
    value = left + right
    return value if value <= MODEL_REVISION_SAFE_INTEGER_MAX

    mark_revision_incomplete(state, 'logical_occurrence_count_overflow')
    MODEL_REVISION_SAFE_INTEGER_MAX
  end

  def mark_revision_incomplete(state, blocker)
    state['complete'] = false
    state['blockers'] << blocker unless state['blockers'].include?(blocker)
  end
end
