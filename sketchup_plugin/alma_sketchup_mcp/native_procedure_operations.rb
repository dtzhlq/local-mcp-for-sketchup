# frozen_string_literal: true

require_relative 'timber_root_upgrade'

require_relative 'native_procedure_registry'
require_relative 'native_procedure_controls'

module AlmaSketchupMCP
  extend self

  NATIVE_PROCEDURE_VERSION = 'native-procedures.v1'.freeze
  NATIVE_PROCEDURE_TYPES = {
    'copy_along' => :PROCEDURE_ID_COPY_ALONG,
    'follow_me' => :PROCEDURE_ID_FOLLOW_ME,
    'solid_tools' => :PROCEDURE_ID_SOLID_TOOLS
  }.freeze
  NATIVE_PROCEDURE_METHODS = %i[attach_procedure procedural? control_entities get_procedure_parameters set_procedure_parameters run_procedures].freeze
  NATIVE_PROCEDURE_ENUMS = {
    'placement_mode' => %w[entire_curve segments corners],
    'distribution' => %w[count distance gap],
    'orientation' => %w[none stairlike roadlike],
    'margin_mode' => %w[absolute relative],
    'operation' => %w[union subtract intersect]
  }.freeze
  NATIVE_PROCEDURE_KEYS = {
    'copy_along' => %w[placement_mode distribution count distance gap exact_spacing orientation margin_mode smooth_corners],
    'follow_me' => [],
    'solid_tools' => %w[operation reverse preserve_target_structure]
  }.freeze
  NATIVE_PROCEDURE_OPERATIONS = %w[native_procedure_attach native_procedure_update native_procedure_recompute native_procedure_edit_controls native_procedure_detach].freeze
  NATIVE_PROCEDURE_MARKER = 'native_procedure_type'.freeze
  NATIVE_PROCEDURE_MAX_COPY_OUTPUTS = 10_000
  NATIVE_PROCEDURE_OUTPUT_GUARD = 'native-output-baseline.v1'.freeze
  NATIVE_PROCEDURE_OUTPUT_BASELINE = 'native_procedure_output_digest'.freeze

  def native_procedure_capabilities
    available = Sketchup.version.to_i >= 27 && defined?(Sketchup::ComponentDefinition) &&
      NATIVE_PROCEDURE_METHODS.all? { |method| Sketchup::ComponentDefinition.method_defined?(method) } &&
      NATIVE_PROCEDURE_TYPES.values.all? { |name| Sketchup.const_defined?(name, false) }
    {
      'version' => NATIVE_PROCEDURE_VERSION, 'api_available' => !!available,
      'supported_types' => available ? NATIVE_PROCEDURE_TYPES.keys + native_procedure_family_catalog.keys : [],
      'length_units' => 'mm', 'instance_policies' => %w[single all],
      'detach_available' => !!available && Sketchup::ComponentDefinition.method_defined?(:make_non_procedural),
      'update_requires_bridge_type_marker' => true, 'output_geometry_editing' => false,
      'output_edit_guard' => available ? NATIVE_PROCEDURE_OUTPUT_GUARD : nil,
      'max_copy_outputs' => NATIVE_PROCEDURE_MAX_COPY_OUTPUTS, 'zero_gap_supported' => true,
      'timber_member_upgrade' => available ? 'timber-member-upgrade.v1' : nil,
      'timber_root_upgrade' => available ? 'timber-root-upgrade.v1' : nil,
      'reviewed_commit_projection' => available ? 'reviewed-timber-commit.v1' : nil,
      'registered_families' => available ? native_procedure_family_catalog.values : []
    }
  end

  # Project only after the normal post-commit snapshot and its complete model
  # revision have been calculated. The signed finalizer independently re-reads
  # the selected subtree, root placement and out-of-scope object fingerprints.
  def reviewed_timber_commit_snapshot(snapshot, operations)
    return snapshot unless operations.length == 1 && snapshot['model_revision_complete'] == true &&
      snapshot.dig('mutation_receipt','commit_state') == 'committed'
    op = operations.first
    return snapshot unless op['instance_policy'] == 'single' && op['entity_path']
    update = op['op'] == 'native_procedure_update' && %w[alma.timber.assembly alma.timber.yf_dian.hall].include?(op['procedure_type'])
    attach = op['op'] == 'native_procedure_attach' && op['timber_source'].is_a?(Hash) && op['procedure_type'].to_s.start_with?('alma.timber.')
    return snapshot unless update || attach
    results = snapshot['native_procedure_results']
    return snapshot unless results.is_a?(Array) && results.length == 1
    result = results.first
    return snapshot unless result.is_a?(Hash)
    native = result['native_procedure']
    return snapshot unless result['operation'] == op['op'] && result['entity_path_before'] == op['entity_path'] &&
      result['instance_policy'] == 'single' && native.is_a?(Hash) && native['procedure_type'] == op['procedure_type'] &&
      native['complete'] == true && native['mutable'] == true && native['parameters'].is_a?(Hash) &&
      op['parameters'].is_a?(Hash) && (op['parameters'].keys - native['parameters'].keys).empty?
    # Keep all occurrence bindings, including shared peers. Preserve the full
    # result for exceptionally large target payloads rather than truncating it.
    bound = result.slice('operation','instance_policy','persistent_id_before','persistent_id_after',
      'entity_path_before','entity_path_after','affected_paths_before','affected_paths_after')
    bound['native_procedure'] = native.slice('version','complete','procedure_type','mutable').merge(
      'parameters'=>native['parameters'].slice(*op['parameters'].keys))
    receipt = snapshot.slice('mutation_receipt','model_revision','model_revision_complete','runtime_profile').merge(
      'projection'=>'reviewed-timber-commit.v1','native_procedure_results'=>[bound])
    JSON.pretty_generate(receipt).bytesize <= 256 * 1024 ? receipt : snapshot
  end

  # Translate the narrower native-procedure contract to the existing reference
  # resolver. A single nested occurrence isolates every ancestor before the
  # selected definition is made unique below.
  def native_procedure_reference(operation, op_name)
    id, path = operation['target_id'], operation['entity_path']
    valid_id = id.is_a?(String) && !id.strip.empty? && !id.match?(/[\0\r\n]/)
    valid_path = path.is_a?(String) && path.match?(/\Apid:[1-9]\d*(?:\.[1-9]\d*)*\z/)
    raise "#{op_name} requires exactly one canonical target_id or entity_path" unless
      (valid_id && path.nil?) || (valid_path && id.nil?)
    policy = operation['instance_policy']
    raise "#{op_name}.instance_policy must be single or all" unless %w[single all].include?(policy)
    return { 'id' => id } if valid_id

    { 'entity_path' => path, 'edit_scope' => 'instance_path',
      'instance_policy' => policy == 'single' ? 'make_unique' : 'definition_wide' }
  end

  def native_procedure_validate_parameters(type, parameters, complete: false)
    return validate_native_family_parameters(type, parameters, complete: complete) if native_procedure_family_catalog.key?(type)
    allowed = NATIVE_PROCEDURE_KEYS[type]
    raise 'native_procedure procedure_type is unsupported' unless allowed
    raise 'native_procedure parameters must be an object' unless parameters.is_a?(Hash)
    raise 'native_procedure parameter keys must be strings' unless parameters.keys.all? { |key| key.is_a?(String) }
    unknown = parameters.keys - allowed
    raise "native_procedure unsupported parameters: #{unknown.join(', ')}" unless unknown.empty?
    parameters.each do |key, value|
      if NATIVE_PROCEDURE_ENUMS.key?(key)
        raise "native_procedure invalid #{key}" unless NATIVE_PROCEDURE_ENUMS[key].include?(value)
      elsif %w[exact_spacing smooth_corners reverse preserve_target_structure].include?(key)
        raise "native_procedure #{key} must be boolean" unless value == true || value == false
      elsif key == 'count'
        raise 'native_procedure count must be an integer between 2 and 10000' unless value.is_a?(Integer) && value.between?(2, 10_000)
      elsif %w[distance gap].include?(key)
        valid = value.is_a?(Numeric) && value.finite? && (key == 'gap' ? value >= 0 : value.positive?)
        raise "native_procedure #{key} is outside its supported millimeter range" unless valid
      end
    end
    if complete && type == 'copy_along' && parameters['placement_mode'] != 'corners'
      distribution = parameters['distribution']
      raise 'native_procedure copy_along requires distribution and its active value' unless
        %w[count distance gap].include?(distribution) && parameters.key?(distribution)
    end
    if complete && type == 'solid_tools' && !parameters.key?('operation')
      raise 'native_procedure solid_tools requires operation'
    end
    parameters
  end

  def native_procedure_parameter_hash(definition)
    raw = definition.get_procedure_parameters
    raise 'native_procedure parameter readback is not a Hash' unless raw.is_a?(Hash)
    raw.each_with_object({}) do |(key, value), result|
      raise 'native_procedure parameter readback has duplicate keys' if result.key?(key.to_s)
      valid = value.is_a?(String) || value == true || value == false || (value.is_a?(Numeric) && value.finite?)
      raise 'native_procedure parameter readback has a non-JSON value' unless valid
      result[key.to_s] = value
    end
  end

  def native_procedure_external_parameters(type, native)
    return native.slice(*native_procedure_family_catalog.fetch(type).fetch('parameters').keys) if native_procedure_family_catalog.key?(type)
    native.select { |key, _| NATIVE_PROCEDURE_KEYS.fetch(type, []).include?(key) }.transform_keys(&:to_s).to_h do |key, value|
      [key, %w[distance gap].include?(key) && value.is_a?(Numeric) ? value.to_f * MM_PER_INCH : value]
    end
  end

  def native_procedure_native_parameters(parameters, type = nil)
    return parameters if native_procedure_family_catalog.key?(type)
    parameters.to_h { |key, value| [key, %w[distance gap].include?(key) ? value.to_f / MM_PER_INCH : value] }
  end

  def native_procedure_type(definition)
    type = definition.respond_to?(:get_attribute) && definition.get_attribute('AlmaSketchupMCP', NATIVE_PROCEDURE_MARKER)
    return type if NATIVE_PROCEDURE_TYPES.key?(type)
    family = native_procedure_family_catalog[type]
    return nil unless family
    # The initial registry convention used an ID marker alone for version 1.
    stored_version = definition.get_attribute('AlmaSketchupMCP', 'native_procedure_version', 1)
    stored_version == family['version'] ? type : nil
  end

  def native_procedure_assert_target!(target, op_name)
    raise "#{op_name} requires a ComponentInstance, not a group or loose geometry" unless
      target.is_a?(Sketchup::ComponentInstance) && !target.is_a?(Sketchup::Group)
    definition = target.definition
    raise "#{op_name} cannot edit Live Components" if definition.respond_to?(:live_component?) && definition.live_component?
    raise "#{op_name} requires the native Procedures API" unless NATIVE_PROCEDURE_METHODS.all? { |method| definition.respond_to?(method) }
    assert_reference_entity_access!(target, op_name)
    definition
  end

  def native_procedure_assert_path!(model, operation)
    return unless operation['entity_path']
    path = model.instance_path_from_pid_path(operation['entity_path'].delete_prefix('pid:'))
    raise 'native_procedure persistent entity path is unavailable' unless path && path.valid?
    path.to_a[0...-1].each do |ancestor|
      assert_reference_entity_access!(ancestor, operation['op'], role: 'ancestor')
      definition = ancestor.respond_to?(:definition) && ancestor.definition
      raise 'native_procedure cannot target generated output or Live Component descendants' if definition &&
        ((definition.respond_to?(:procedural?) && definition.procedural?) || (definition.respond_to?(:live_component?) && definition.live_component?))
    end
  end

  # Enumerate the explicit definition-wide impact and reject locked/generated
  # occurrences before changing anything. Single edits use only their own path.
  def native_procedure_definition_paths(model, target_definition, guard: false)
    # Top-level timber roots can contain hundreds of thousands of expanded
    # members. Their direct instance owners already identify every root peer.
    if !guard && target_definition.respond_to?(:instances)
      refs = target_definition.instances
      if !refs.empty? && refs.all? { |i| i.respond_to?(:parent) && i.parent.equal?(model) }
        ids = refs.map { |instance| entity_persistent_id(instance) }
        raise 'native_procedure occurrence identity unavailable' unless ids.all? { |id| id.to_s.match?(/\A[1-9]\d*\z/) }
        return ids.map { |id| "pid:#{id}" }.sort
      end
    end
    paths, visited, instance_objects = [], 0, []
    walk = lambda do |entities, ancestors, stack|
      entities.each do |entity|
        next unless entity.is_a?(Sketchup::ComponentInstance) || entity.is_a?(Sketchup::Group)
        visited += 1
        raise 'native_procedure occurrence limit exceeded' if visited > 100_000
        chain = ancestors + [entity]
        definition = entity.definition
        if definition.equal?(target_definition)
          instance_objects << entity.object_id
          if guard
            chain.each { |entry| assert_reference_entity_access!(entry, 'native_procedure', role: 'affected occurrence') }
            chain[0...-1].each do |ancestor|
              parent = ancestor.definition
              raise 'native_procedure all would modify generated output or a Live Component' if
                (parent.respond_to?(:procedural?) && parent.procedural?) || (parent.respond_to?(:live_component?) && parent.live_component?)
            end
          end
          ids = chain.map { |entry| entity_persistent_id(entry) }
          raise 'native_procedure occurrence identity unavailable' unless ids.all? { |id| id.to_s.match?(/\A[1-9]\d*\z/) }
          paths << "pid:#{ids.join('.')}"
        end
        raise 'native_procedure recursive component definition' if stack.include?(definition.object_id)
        walk.call(definition.entities, chain, stack + [definition.object_id])
      end
    end
    walk.call(model.entities, [], [])
    if guard && target_definition.respond_to?(:instances)
      missing = target_definition.instances.select { |instance| !instance.respond_to?(:valid?) || instance.valid? }.map(&:object_id) - instance_objects
      raise 'native_procedure all has unplaced or control-only instances outside the addressable scope' unless missing.empty?
    end
    paths.sort
  end

  def native_procedure_control_digest(definition)
    native_procedure_entities_digest(definition.control_entities)
  end

  def native_procedure_entities_digest(entities, native_output:false)
    state = { 'unique_entity_limit' => MODEL_REVISION_UNIQUE_ENTITY_LIMIT, 'unique_entities' => 0, 'reachable_definitions' => 0,
      'definition_reports' => {}, 'definition_keys_by_object' => {}, 'definition_objects_by_key' => {},
      'classification_schemas' => [], 'native_classification_by_definition' => {}, 'complete' => true, 'blockers' => [] }
    result = revision_entities_report(entities,state,[],native_procedure_output:native_output)
    raise 'native_procedure geometry fingerprint incomplete' unless state['complete']
    result['digest']
  end

  # Built-in procedures cannot merge edits made directly to their generated
  # output. Only a successful bridge generation establishes the saved baseline;
  # inspection never blesses changed geometry. Native-panel regeneration may
  # also change this fingerprint: without proof of its origin, the Agent refuses
  # a subsequent regeneration and leaves the native result intact. Registered
  # families retain their own generation and manual-control reconciliation.
  def native_procedure_output_guard(definition, type = native_procedure_type(definition))
    return nil unless NATIVE_PROCEDURE_TYPES.key?(type)
    baseline = definition.get_attribute('AlmaSketchupMCP', NATIVE_PROCEDURE_OUTPUT_BASELINE)
    status = if !baseline.is_a?(String) || !baseline.match?(/\Asha256:[0-9a-f]{64}\z/)
               'baseline_missing'
             elsif native_procedure_entities_digest(definition.entities, native_output: true) == baseline
               'unchanged'
             else
               'changed'
             end
    { 'version' => NATIVE_PROCEDURE_OUTPUT_GUARD, 'status' => status,
      'regeneration_allowed' => status == 'unchanged' }
  rescue StandardError
    { 'version' => NATIVE_PROCEDURE_OUTPUT_GUARD, 'status' => 'unavailable', 'regeneration_allowed' => false }
  end

  def native_procedure_assert_preserved_output!(definition, type)
    guard = native_procedure_output_guard(definition, type)
    return if guard.nil? || guard['regeneration_allowed']
    raise "native_procedure output preservation cannot be verified (#{guard['status']}); keep the current geometry or explicitly detach it. Agent regeneration is refused."
  end

  def native_procedure_record_output_baseline!(definition, type)
    return unless NATIVE_PROCEDURE_TYPES.key?(type)
    digest = native_procedure_entities_digest(definition.entities, native_output: true)
    definition.set_attribute('AlmaSketchupMCP', NATIVE_PROCEDURE_OUTPUT_BASELINE, digest)
  end

  # Bound the number of generated component copies before invoking native code.
  # Count every edge as a segment and every copied source separately, even when
  # the native implementation can merge segments or deduplicate shared corners.
  # The outer target instance transform is intentionally excluded: generation
  # happens in its definition's local space.
  def native_procedure_copy_output_estimate(definition, parameters, attaching:)
    controls = (attaching ? definition.entities : definition.control_entities).to_a
    standalone_edge = lambda { |entity| entity.is_a?(Sketchup::Edge) && entity.faces.empty? }
    instances = controls.select { |entity| entity.is_a?(Sketchup::ComponentInstance) && !entity.is_a?(Sketchup::Group) }
    raw_edges = controls.select { |entity| standalone_edge.call(entity) }
    candidates = []
    candidates << [nil, raw_edges] unless raw_edges.empty?
    instances.each do |instance|
      contents = instance.definition.entities.to_a
      candidates << [instance, contents] if !contents.empty? && contents.all? { |entity| standalone_edge.call(entity) }
    end
    raise 'native_procedure copy_along resource bound requires one unambiguous standalone-edge path' unless candidates.length == 1
    path_instance, edges = candidates.first
    source_count = instances.count { |instance| !instance.equal?(path_instance) }
    raise 'native_procedure copy_along resource bound requires at least one source component' if source_count.zero?
    matrix = if path_instance
               raise 'native_procedure copy_along path transformation unavailable' unless path_instance.respond_to?(:transformation)
               path_instance.transformation.to_a
             else
               [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
             end
    valid_matrix = matrix.is_a?(Array) && matrix.length == 16 && matrix.all? { |value| value.is_a?(Numeric) && value.finite? } &&
      [3, 7, 11].all? { |index| matrix[index].abs <= 1e-12 } && (matrix[15] - 1).abs <= 1e-12
    raise 'native_procedure copy_along path transformation is not a finite affine matrix' unless valid_matrix
    lengths = edges.map do |edge|
      vertices = edge.vertices
      raise 'native_procedure copy_along path edge endpoints unavailable' unless vertices.length == 2
      # Point3d coordinates are SketchUp Length objects, which need not inherit
      # Numeric. Convert the trusted native API values before finite checking.
      endpoints = vertices.map { |vertex| [vertex.position.x, vertex.position.y, vertex.position.z].map(&:to_f) }
      raise 'native_procedure copy_along path endpoints are not finite' unless endpoints.flatten.all?(&:finite?)
      delta = 3.times.map { |axis| endpoints[1][axis] - endpoints[0][axis] }
      transformed = 3.times.map { |axis| matrix[axis] * delta[0] + matrix[4 + axis] * delta[1] + matrix[8 + axis] * delta[2] }
      length = Math.sqrt(transformed.sum { |value| value * value }) * MM_PER_INCH
      raise 'native_procedure copy_along path length is not finite and positive' unless length.finite? && length.positive?
      length
    end
    total_length = lengths.sum
    raise 'native_procedure copy_along total path length is not finite' unless total_length.finite?
    mode = parameters.fetch('placement_mode', 'entire_curve')
    per_source = if mode == 'corners'
                   edges.length + 1
                 elsif parameters['distribution'] == 'count'
                   parameters.fetch('count') * (mode == 'segments' ? edges.length : 1)
                 else
                   spacing = parameters[parameters['distribution']]
                   if parameters['distribution'] == 'gap' && spacing == 0
                     spacing = instances.reject { |source| source.equal?(path_instance) }.map { |source| minimum_copy_width_mm(source) }.min
                   end
                   raise 'native_procedure copy_along spacing must be positive for a safe resource bound' unless
                     spacing.is_a?(Numeric) && spacing.finite? && spacing.positive?
                   (mode == 'segments' ? lengths : [total_length]).sum do |length|
                     ratio = length / spacing
                     ratio.finite? ? ratio.ceil + 2 : NATIVE_PROCEDURE_MAX_COPY_OUTPUTS + 1
                   end
                 end
    upper_bound = per_source * source_count
    raise "native_procedure copy_along estimated output #{upper_bound} exceeds #{NATIVE_PROCEDURE_MAX_COPY_OUTPUTS} component copies" if upper_bound > NATIVE_PROCEDURE_MAX_COPY_OUTPUTS
    { 'maximum_component_copies' => upper_bound, 'limit' => NATIVE_PROCEDURE_MAX_COPY_OUTPUTS,
      'source_components' => source_count, 'path_edges' => edges.length, 'path_length_mm' => total_length }
  end

  # Uses build_model's existing atomic transaction; deliberately never opens an
  # operation, explodes a component, or writes a procedure's generated output.
  def apply_native_procedure(model, operation, results: (@native_procedure_results ||= []))
    name = operation['op']
    if operation['entity_path']
      rebound = results.find { |r| r['entity_path_before'] == operation['entity_path'] && r['entity_path_after'] }
      operation = operation.merge('entity_path' => rebound['entity_path_after']) if rebound
    end
    raise 'native_procedure unavailable: SketchUp 2027 native API required' unless native_procedure_capabilities['api_available']
    raise 'native_procedure requires a closed model edit context' if model.respond_to?(:active_path) && model.active_path && !model.active_path.empty?
    allowed = %w[op target_id entity_path instance_policy]
    allowed += %w[procedure_type parameters timber_source] if name == 'native_procedure_attach'
    allowed += %w[parameters procedure_type] if name == 'native_procedure_update'
    allowed << 'controls' if name == 'native_procedure_edit_controls'
    allowed << 'retain' if name == 'native_procedure_detach'
    raise 'native_procedure operation is unsupported' unless NATIVE_PROCEDURE_OPERATIONS.include?(name)
    raise 'native_procedure has unsupported operation fields' unless (operation.keys - allowed).empty?
    native_procedure_reference(operation, name)
    native_procedure_assert_path!(model, operation)
    # Read first without invoking the resolver's make_unique behavior.
    target = find_referenced_entity(model, operation.merge('instance_policy' => 'all'), name)
    if operation['target_id']
      matches = model.entities.to_a.select { |entity| [entity_id(entity), entity_persistent_id(entity)].include?(operation['target_id']) }
      raise 'native_procedure target_id must identify exactly one root instance' unless matches.length == 1 && matches.first.equal?(target)
    end
    definition = native_procedure_assert_target!(target, name)
    attaching = name == 'native_procedure_attach'
    raise 'native_procedure attach requires a non-procedural component' if attaching && definition.procedural?
    raise 'native_procedure target is not procedural' if !attaching && !definition.procedural?
    type = attaching ? operation['procedure_type'] : native_procedure_type(definition)
    raise 'Whole-building timber attachment requires its captured source' if attaching && TimberRootUpgrade::TYPES.value?(type) && !operation.key?('timber_source')
    raise 'native_procedure type is unknown; existing unmarked procedures cannot be mutated' unless NATIVE_PROCEDURE_TYPES.key?(type) || native_procedure_family_catalog.key?(type) || name == 'native_procedure_detach'
    if name == 'native_procedure_update' && operation.key?('procedure_type')
      raise 'declared family differs from target' unless native_procedure_family_catalog.key?(type) && type == operation['procedure_type']
    end
    detaching = name == 'native_procedure_detach'
    edit_controls = name == 'native_procedure_edit_controls'
    raise 'SketchUp does not expose make_non_procedural' if detaching && !definition.respond_to?(:make_non_procedural)
    raise 'retain must be input or output' if detaching && !%w[input output].include?(operation['retain'])
    raise 'requested output is empty; cannot keep output' if detaching && operation['retain'] == 'output' && definition.entities.to_a.empty?
    raise 'control edit requires Follow Me' if edit_controls && type != 'follow_me'
    patch = %w[native_procedure_attach native_procedure_update].include?(name) ? operation['parameters'] : {}
    if attaching && native_procedure_family_catalog.key?(type)
      defaults = native_procedure_family_catalog[type]['parameters'].select { |_,spec| spec.key?('default') }.transform_values { |spec| spec['default'] }
      patch = defaults.merge(patch)
    end
    native_procedure_validate_parameters(type, patch, complete: attaching) unless detaching
    raise 'native_procedure update requires a nonempty parameters patch' if name == 'native_procedure_update' && patch.empty?
    existing = (attaching || detaching) ? {} : native_procedure_parameter_hash(definition)
    external = native_procedure_external_parameters(type, existing)
    validate_native_family_parameters(type, external, complete: true) if !attaching && !detaching && native_procedure_family_catalog.key?(type)
    merged = external.merge(patch)
    # Native readback may retain sentinel values for inactive distributions.
    # User-supplied fields were all checked above; only the selected mode's
    # count/spacing is an executable requirement for the merged native state.
    effective = merged.reject do |key, _|
      type == 'copy_along' && %w[count distance gap].include?(key) &&
        (merged['placement_mode'] == 'corners' || key != merged['distribution'])
    end
    native_procedure_validate_parameters(type, effective, complete: true) unless detaching
    copy_estimate = native_procedure_copy_output_estimate(definition, effective, attaching: attaching) if !detaching && type == 'copy_along'
    TimberRootUpgrade.verify!(model, target, operation) if operation.key?('timber_source')
    # Check before make_unique or any control replacement: refusal must not
    # split shared definitions or modify even a single selected occurrence.
    native_procedure_assert_preserved_output!(definition, type) unless attaching || detaching
    original_pid = entity_persistent_id(target)
    affected_before = native_procedure_definition_paths(model, definition, guard: operation['instance_policy'] == 'all')
    if operation['instance_policy'] == 'single'
      target = find_referenced_entity(model, operation, name)
      definition = native_procedure_assert_target!(target, name)
      shared = definition.respond_to?(:instances) && definition.instances.length > 1
      if shared
        raise 'native_procedure target cannot be made unique' unless target.respond_to?(:make_unique)
        target.make_unique
        raise 'native_procedure make_unique did not isolate the selected definition' if target.definition.equal?(definition)
        definition = target.definition
      end
    end
    if name == 'native_procedure_update' && defined?(TimberGenericFields) && type == TimberGenericFields::ROOT && patch.key?('member_overrides')
      TimberGenericProcedures.apply_member_overrides!(definition,patch.fetch('member_overrides'))
    end
    input_before = (attaching || detaching || edit_controls) ? nil : native_procedure_control_digest(definition)
    if attaching
      id = NATIVE_PROCEDURE_TYPES.key?(type) ? Sketchup.const_get(NATIVE_PROCEDURE_TYPES.fetch(type)) : type
      if operation.key?('timber_source')
        TimberRootUpgrade.attach!(model, target, operation)
        definition = target.definition
      else
        checked_native_generation(definition,type,patch) do
          definition.attach_procedure(id, native_procedure_native_parameters(patch, type))
        end
      end
      raise 'native_procedure attach failed' unless definition.procedural?
      definition.set_attribute('AlmaSketchupMCP', NATIVE_PROCEDURE_MARKER, type)
      family = native_procedure_family_catalog[type]
      definition.set_attribute('AlmaSketchupMCP', 'native_procedure_version', family['version']) if family
    elsif detaching
      definition.make_non_procedural(operation['retain'] == 'input' ? :keep_input : :keep_output)
      raise 'SketchUp did not detach the procedure' if definition.procedural?
      if definition.respond_to?(:delete_attribute)
        definition.delete_attribute('AlmaSketchupMCP', NATIVE_PROCEDURE_MARKER)
        definition.delete_attribute('AlmaSketchupMCP', 'native_procedure_version')
        definition.delete_attribute('AlmaSketchupMCP', NATIVE_PROCEDURE_OUTPUT_BASELINE)
      end
    elsif edit_controls
      replace_follow_me_controls(definition, operation.fetch('controls'))
      definition.run_procedures(:force)
    elsif name == 'native_procedure_update'
      checked_native_generation(definition,type,patch) do
        definition.set_procedure_parameters(existing.merge(native_procedure_native_parameters(patch, type)))
      end
    else
      checked_native_generation(definition,type) { definition.run_procedures(:force) }
    end
    if defined?(YfDianProcedures) && type.to_s.start_with?(YfDianProcedures::PREFIX) && !detaching
      YfDianProcedures.finish_projection!(definition)
    end
    raise 'native_procedure changed the preserved input geometry' if input_before && native_procedure_control_digest(definition) != input_before
    raise 'native_procedure generated no output' if !detaching && definition.entities.to_a.empty?
    readback = detaching ? {} : native_procedure_parameter_hash(definition)
    native_procedure_native_parameters(patch, type).each do |key, expected|
      actual = readback[key]
      equal = expected.is_a?(Numeric) && actual.is_a?(Numeric) ? (actual - expected).abs <= 1e-9 * [1.0, expected.abs].max : actual == expected
      if !equal && operation.key?('timber_source') && %w[bay_lengths project_parameters topology_changes member_overrides shape_json start_mm end_mm].include?(key)
        equal = JSON.parse(actual) == JSON.parse(expected)
      end
      raise "native_procedure parameter #{key} failed readback" unless equal
    end
    affected_after = native_procedure_definition_paths(model, definition)
    raise 'native_procedure single edit still affects multiple occurrences' if operation['instance_policy'] == 'single' && affected_after.length != 1
    native_procedure_record_output_baseline!(definition, type) unless detaching
    procedure_summary = native_procedure_snapshot(definition)
    raise 'native_procedure readback summary is unavailable' unless detaching || (procedure_summary && procedure_summary['complete'])
    if !detaching && NATIVE_PROCEDURE_TYPES.key?(type) && procedure_summary.dig('output_edit_guard', 'regeneration_allowed') != true
      raise 'native_procedure could not verify the new output baseline'
    end
    results << {
      'operation' => name, 'instance_policy' => operation['instance_policy'],
      'persistent_id_before' => original_pid, 'persistent_id_after' => entity_persistent_id(target),
      'entity_path_before' => operation['entity_path'] || "pid:#{original_pid}",
      'affected_paths_before' => affected_before, 'affected_paths_after' => affected_after,
      'entity_path_after' => operation['instance_policy'] == 'single' ? affected_after.first : nil,
      'copy_output_estimate' => copy_estimate, 'retained_geometry' => operation['retain'],
      'native_procedure' => procedure_summary
    }
    target
  rescue StandardError
    YfDianProcedures.discard_projection(definition) if defined?(YfDianProcedures) && definition
    raise
  end

  # Assembly readback uses the Merkle digest for the entire output and control
  # geometry. The full public procedure snapshot remains available on inspection.
  def assembly_native_procedure_snapshot(definition, catalog: false)
    return nil unless definition.respond_to?(:procedural?) && definition.procedural?
    type = native_procedure_type(definition)
    return native_procedure_snapshot(definition) unless type.to_s.start_with?('alma.timber.yf_dian.')
    if catalog
      return { 'version' => NATIVE_PROCEDURE_VERSION, 'procedural' => true, 'procedure_type' => type,
        'projection' => 'registered_family_reference', 'type_source' => 'bridge_marker' }
    end
    native_procedure_snapshot(definition, include_geometry: false)
  end

  def native_procedure_snapshot(definition, limit: 256, include_geometry: true)
    return nil unless definition.respond_to?(:procedural?) && definition.procedural?
    type = native_procedure_type(definition)
    parameter_error = nil
    begin
      native = native_procedure_parameter_hash(definition)
    rescue StandardError => error
      parameter_error = error.message
    end
    family = native_procedure_family_catalog[type]
    if family && native
      begin
        validate_native_family_parameters(type, native_procedure_external_parameters(type, native), complete: true)
      rescue ArgumentError => error
        parameter_error = error.message
      end
    end
    typed = type && !parameter_error
    output_guard = native_procedure_output_guard(definition, type)
    mutable = !!typed && (output_guard.nil? || output_guard['regeneration_allowed'])
    family_details = {}
    family_details['output_edit_guard'] = output_guard if output_guard
    if typed && defined?(YfDianProcedures) && type == YfDianProcedures::ROOT && definition.get_attribute(YfDianProcedures::DICT, 'source')
      family_details['yf_bay_edit'] = YfDianProcedures.bay_edit_inventory(definition, nil, native)
    end
    unless include_geometry
      return { 'version' => NATIVE_PROCEDURE_VERSION, 'projection' => 'assembly_parameters',
        'complete' => parameter_error.nil?, 'procedural' => true, 'procedure_type' => type,
        'type_source' => type ? 'bridge_marker' : 'unavailable', 'mutable' => mutable,
        'parameters' => typed ? native_procedure_external_parameters(type, native) : nil,
        'parameters_native' => native, 'parameter_error' => parameter_error,
        'parameter_units' => family && family.fetch('parameters').each_with_object({}) { |(key, spec), units| units[key] = spec['unit'] if spec['unit'] },
        'last_generation_error' => definition.instance_variable_get(:@alma_last_generation_error),
        'control_geometry_included' => false, 'output_geometry_included' => false }.merge(family_details)
    end
    rows, edge_rows, total = [], [], 0
    walk = lambda do |entities, ancestors, stack|
      entities.each do |entity|
        total += 1
        return if total > limit
        path = ancestors + [entity_persistent_id(entity)]
        row = { 'persistent_id' => entity_persistent_id(entity), 'control_path' => path,
          'entity_type' => revision_entity_type(entity), 'name' => entity.respond_to?(:name) ? entity.name.to_s : nil }
        row['transformation'] = revision_local_transformation(entity) if entity.respond_to?(:transformation)
        if entity.is_a?(Sketchup::Edge)
          row['endpoints_mm'] = entity.vertices.map { |vertex| point_to_mm(vertex.position) }
          edge_rows << row
        end
        rows << row
        if entity.respond_to?(:definition)
          child = entity.definition
          raise 'native_procedure recursive input geometry' if stack.include?(child.object_id)
          walk.call(child.entities, path, stack + [child.object_id])
        end
      end
    end
    walk.call(definition.control_entities, [], [definition.object_id])
    if definition.instance_variable_defined?(:@alma_last_generation_error)
      family_details['last_generation_error'] = definition.instance_variable_get(:@alma_last_generation_error)
    end
    if defined?(TimberGenericProcedures) && type == TimberGenericFields::ROOT
      family_details['assembly_source_hash'] = definition.get_attribute(TimberGenericProcedures::DICT, 'signature')
      family_details['assembly_custom_controls'] = TimberGenericProcedures.custom_slot_ids(definition)
      family_details['assembly_member_overrides'] = TimberGenericProcedures.controls(definition).each_with_object({}) do |(id, member), overrides|
        patch = TimberGenericProcedures.member_delta(member)
        overrides[id] = patch unless patch.empty?
      end
    end
    {
      'version' => NATIVE_PROCEDURE_VERSION, 'complete' => parameter_error.nil?, 'procedural' => true, 'procedure_type' => type,
      'type_source' => type ? 'bridge_marker' : 'unavailable', 'mutable' => mutable,
      'parameters' => typed ? native_procedure_external_parameters(type, native) : nil,
      'parameters_native' => native, 'parameter_error' => parameter_error,
      'family' => typed ? family : nil,
      'length_units' => typed && type == 'copy_along' ? 'mm' : nil,
      'parameter_units' => typed && family ? family.fetch('parameters').each_with_object({}) { |(key,spec), units| units[key] = spec['unit'] if spec['unit'] } : nil,
      'control_summary' => { 'entities' => rows, 'edges' => edge_rows, 'truncated' => total > limit,
        'coordinate_space' => 'each_entity_parent_definition', 'length_units' => 'mm',
        'transformation_translation_units' => 'inches' },
      'output_summary' => { 'direct_entity_count' => definition.entities.to_a.length,
        'faces' => count_faces(definition.entities), 'edges' => count_edges(definition.entities),
        'bounding_box' => definition.entities.respond_to?(:bounds) ? bounds_hash(definition.entities.bounds) : nil }
    }.merge(family_details)
  rescue StandardError => error
    { 'version' => NATIVE_PROCEDURE_VERSION, 'procedural' => true, 'complete' => false, 'mutable' => false, 'error' => error.message }
  end
end
