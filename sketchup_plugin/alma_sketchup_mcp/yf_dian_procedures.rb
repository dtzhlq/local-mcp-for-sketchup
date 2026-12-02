# frozen_string_literal: true
require 'json'
require_relative 'native_procedure_registry'
require_relative 'timber_rule_compiler'
require_relative 'timber_part_graph'
require_relative 'yf_dian_graph'

require_relative 'timber_linear_procedures'

module AlmaSketchupMCP
  module YfDianProcedures
    extend self
    PREFIX = 'alma.timber.yf_dian.'
    DICT = 'AlmaYfDian'
    ROOT = PREFIX + 'hall'
    SOURCE_BINDING_FIELDS = %w[id parameters rule_binding rendering_version native_roof_programs material_map].freeze
    SECTIONS = { 'timber_frame'=>'frame', 'door_window_enclosure'=>'enclosure', 'main_roof'=>'roof',
      'subsidiary_roof_frame'=>'subsidiary', 'roof_ridges'=>'ridges', 'paired_chiwei'=>'chiwei', 'eave_terminals'=>'terminals' }.freeze
    MEMBER_NAMES = %w[column beam bracket rafter tile ridge tiled_ridge joinery lattice_window ornament member].freeze
    TITLES = { 'hall'=>'五间十架椽殿堂', 'frame'=>'大木构架', 'enclosure'=>'门窗围护', 'roof'=>'主屋面',
      'subsidiary'=>'副阶', 'ridges'=>'瓦脊装配', 'chiwei'=>'成对鸱尾', 'terminals'=>'檐端装饰',
      'column'=>'柱', 'beam'=>'梁枋', 'bracket'=>'铺作', 'rafter'=>'椽', 'tile'=>'瓦', 'ridge'=>'脊',
      'tiled_ridge'=>'叠瓦脊', 'lattice_window'=>'破子棂窗', 'joinery'=>'门窗构件', 'ornament'=>'装饰构件', 'member'=>'规则构件' }.freeze
    FIELDS = {
      'tile_detail'=>{ 'type'=>'string','enum'=>%w[light surface detailed],'default'=>'light','label'=>'瓦作表现（light / surface / detailed）' },
      'rafter_spacing_chi'=>['主屋面椽距上限（尺）',0.6,2,0.925],
      'subsidiary_rafter_spacing_chi'=>['副阶椽距上限（尺）',0.6,2,0.875],
      'tile_pitch_chi'=>['瓦陇中心距（尺）',0.7,1.3,0.95],
      'wing_lift_fen'=>{ 'type'=>'number', 'unit'=>'材份', 'minimum'=>0, 'maximum'=>30, 'default'=>9.5, 'label'=>'翼角飞椽端附加起翘（材份）' },
      'side_bay_pairs'=>{ 'type'=>'integer', 'unit'=>'pair','minimum'=>1,'maximum'=>3,'default'=>2,'label'=>'明间两侧开间对数（1 至 3）' },
      'chi_mm'=>['尺长（毫米）',200,400,nil], 'middle_bay_chi'=>['当心间面阔（尺）',18,36,27],
      'side_bay_chi'=>['次梢间面阔（尺）',12,24,18], 'step_chi'=>['步架（尺）',3,7.5,6],
      'column_height_chi'=>['檐柱高（尺）',18,32,26], 'subsidiary_width_chi'=>['副阶宽（尺）',6,14,10],
      'subsidiary_column_height_chi'=>['副阶柱高（尺）',9,18,13], 'door_height_chi'=>['门高（尺）',7,24,12],
      'window_width_chi'=>['破子棂窗宽（尺）',10,14,14]
    }.to_h do |key, value|
      next [key, value] if value.is_a?(Hash)
      label, min, max, default = value
      spec = { 'label'=>label, 'type'=>key == 'window_width_chi' ? 'integer' : 'number',
        'unit'=>key == 'chi_mm' ? 'mm' : '尺', 'minimum'=>min, 'maximum'=>max }
      default.nil? ? spec['required'] = true : spec['default'] = default
      [key, spec]
    end.freeze
    BAY_ACTIONS = 'bay_change_actions'
    OVERRIDES = 'member_overrides'
    SCHEMA = FIELDS.merge(OVERRIDES => { 'type'=>'string', 'label'=>'单件规则覆盖（实例路径与参数的 JSON 数组）', 'default'=>'[]' }).freeze

    DIMENSIONS = { 'column_diameter_mm'=>'柱身直径（毫米）', 'section_width_mm'=>'梁椽截面宽（毫米）',
      'section_height_mm'=>'梁椽截面高（毫米）', 'cai_fen_mm'=>'铺作一份（毫米）', 'bars'=>'窗棂数',
      'ridge_width_mm'=>'脊身宽（毫米）','ridge_course_height_mm'=>'脊瓦每层高度（毫米）' }.freeze

    def schema(kind)
      names = case kind
              when PREFIX+'member.column' then %w[column_diameter_mm]
              when PREFIX+'member.beam', PREFIX+'member.rafter' then %w[section_width_mm section_height_mm]
              when PREFIX+'member.bracket' then %w[cai_fen_mm]
              when PREFIX+'member.lattice_window' then %w[bars]
              when PREFIX+'member.tiled_ridge' then %w[ridge_width_mm ridge_course_height_mm]
              else []
              end
      fields = if kind == ROOT
                 SCHEMA.merge(BAY_ACTIONS=>{'type'=>'string','label'=>'删跨时处理已改构件（JSON）','default'=>'[]'})
               else
                 SCHEMA.reject { |key,_| key=='side_bay_pairs' }
               end
      fields.merge(names.to_h do |key|
        field = if key == 'bars'
                  { 'type'=>'integer','unit'=>'count','minimum'=>1,'maximum'=>128 }
                else
                  { 'type'=>'number','unit'=>'mm','minimum'=>0.001 }
                end
        [key, field.merge('label'=>DIMENSIONS.fetch(key))]
      end)
    end

    def family(role, dimensions = {})
      return ROOT if role == 'yingzao_fashi_dian'
      return PREFIX + 'assembly.' + SECTIONS.fetch(role) if SECTIONS.key?(role)
      return PREFIX+'member.lattice_window' if role == 'po_zi_ling_window' && dimensions.key?('bars')
      return PREFIX+'member.tiled_ridge' if role == 'tiled_ridge' && dimensions.key?('ridge_width_mm')
      kind = case role
             when /bracket|^(dou|dou_ear|jiaohu|san|ludou|nidao|man|hua|guazi|ling|lower_ang|huatouzi|shuatou|corner_ludou|cross_ang|you_ang|diagonal_ang)$/ then 'bracket'
             when /rafter/ then 'rafter'
             when /ridge_cap_tile|pan_tile|cover_tile|tile_end/ then 'tile'
             when /ridge_course|ridge_white_mortar|tiled_ridge/ then 'ridge'
             when /column_stone|shuttle_column|^column$/ then 'column'
             when /beam|purlin|fang|lane|mingfu|caofu|mojiao|liaoyan|post|brace|bearing/ then 'beam'
             when /door|window|po_zi_ling|plain_infill/ then 'joinery'
             when /chiwei|beast|pinga|flame_pearl/ then 'ornament'
             else 'member'
             end
      kind = 'member' if %w[column beam bracket].include?(kind) && dimensions.empty?
      kind = 'beam' if dimensions.key?('section_width_mm') && kind != 'rafter'
      PREFIX + 'member.' + kind
    end

    def compile(source, parameters, member_edits={}, bay_edit: nil)
      request = { 'kind'=>'traditional_timber', 'id'=>source.fetch('id'), 'parameters'=>parameters, 'yf_member_edits'=>member_edits }
      request['rendering_version'] = source['rendering_version'] if source['rendering_version']
      request['yf_bay_edit'] = bay_edit if bay_edit
      result = TimberRuleCompiler.compile(request)
      provenance = result.fetch('provenance')
      binding = { 'id'=>provenance.fetch('rule_id'), 'version'=>provenance.fetch('rule_version'), 'sha256'=>provenance.fetch('rule_hash') }
      raise ArgumentError, 'YF rule package differs from the authored hall' unless source.fetch('rule_binding') == binding
      raise ArgumentError, 'YF rendering differs from the authored hall' if source['rendering_version'] && source['rendering_version'] != provenance['rendering_version']
      result
    end

    def read_overrides(value)
      rows = JSON.parse(value)
      raise ArgumentError, 'Expected an array of member overrides' unless rows.is_a?(Array)
      rows.each do |row|
        unless row.is_a?(Hash) && row.keys.sort == %w[parameters path] && row['path'].is_a?(Array) &&
            !row['path'].empty? && row['path'].all? { |step| step.is_a?(String) && !step.empty? } &&
            row['parameters'].is_a?(Hash) && !row['parameters'].empty? && !row['parameters'].key?('side_bay_pairs') && (row['parameters'].keys - FIELDS.keys - DIMENSIONS.keys).empty?
          raise ArgumentError, 'Each member override requires an occurrence path and original YF parameters'
        end
      end
      rows
    end

    # All inputs already come from the ordinary, rule-compiled PartGraph.
    # Validate the entire reachable closure before attaching any procedure.
    def attach_hall!(root, input, material_map, existing_instance: nil)
      raise ArgumentError, 'An existing root cannot be converted by the creation hook' unless existing_instance ? root.instances == [existing_instance] : root.instances.empty?
      source = { 'id'=>input.fetch('id'), 'rule_binding'=>input.fetch('rule_binding') }
      source['rendering_version'] = input['rendering_version'] if input['rendering_version']
      source['native_roof_programs'] = !existing_instance && !!defined?(Sketchup::PROCEDURE_ID_COPY_ALONG) &&
        !!defined?(Sketchup::PROCEDURE_ID_FOLLOW_ME)
      recipe = compile(source, input.fetch('parameters'))
      # Persist the renderer actually used, including direct DSL creation without
      # an explicit version, so future regenerations cannot select a new default.
      source['rendering_version'] = recipe.fetch('provenance').fetch('rendering_version')
      yield recipe if block_given?
      root_path = input.fetch('part_path', [])
      raise ArgumentError, 'Invalid authored YF placement path' unless root_path.is_a?(Array) && root_path.all? { |entry| entry.is_a?(String) }
      attach_tree(root, recipe, root_path, source, material_map, owner:existing_instance)
    end

    def attach_tree(root, recipe, root_path, source, material_map, owner:nil, projection:false, retained:{}, copied_programs:{})
      parts = YfDianGraph.index(recipe)
      authored = recipe.fetch('parameters')
      attached = {}
      linear = {}
      retained_programs = []
      owners = owner ? {owner=>true} : {}
      walk = lambda do |definition, id, path, reference|
        next if retained.key?(definition)
        if attached.key?(definition)
          raise 'YF definition represents two source parts' unless attached[definition].first == id
          next
        end
        part = parts.fetch(id)
        physical = definition.entities.grep(Sketchup::ComponentInstance).group_by(&:name)
        part.fetch('assembly').fetch('children').each do |edge|
          child = parts.fetch(edge.fetch('part_id'))
          next unless child['assembly']
          key = YfDianGraph.occurrence(edge)
          matches = physical.fetch(key, [])
          raise "Missing or ambiguous YF source occurrence #{key}" unless matches.length == 1
          instance = matches.first
          owners[instance] = true
          walk.call(instance.definition, child['id'], path + [key], edge)
        end
        if copied_programs.key?(id)
          retained_programs << definition
        elsif source['native_roof_programs']
          children = part.fetch('assembly').fetch('children')
          if children.one?
            leaf = parts.fetch(children.first.fetch('part_id'))
            linear[definition] = leaf if leaf['shape'] && (TimberLinearProcedures::YF_TILE_BATCH_ROLES.include?(leaf['role']) ||
              TimberLinearProcedures::YF_SWEEP_ROLES.include?(leaf['role']))
          end
        end
        next if projection && definition.equal?(root)
        original_id = part.fetch('yf_source_part_id',id)
        dimensions = part.fetch('yf_dimensions'){recipe.fetch('native_member_fields').fetch(original_id,{})}
        design = part.fetch('yf_design',authored)
        inherited = part.fetch('yf_dimension_overrides'){recipe.fetch('native_member_edits',{}).fetch(original_id,{})}
        attached[definition] = [id, original_id, path, family(part.fetch('role'), dimensions), reference, dimensions, design, inherited]
      end
      chosen, placement_ref = YfDianGraph.resolve(parts, recipe.fetch('root_id'), root_path)
      walk.call(root, chosen.fetch('id'), root_path, placement_ref)
      attached.each_key do |definition|
        raise 'YF source definition already procedural or referenced outside this new hall' if definition.procedural? || definition.instances.any? { |i| !owners[i] }
      end
      retained_programs.each { |member| member.set_attribute(TimberLinearProcedures::DICT, 'has_rules', true) }
      linear.each do |member, leaf|
        TimberLinearProcedures.install_yf_roof_program(member, leaf, material_map)
      end
      attached.each do |definition, (_id, original_id, path, kind, reference, dimensions, design, inherited)|
        binding = source.slice('id','rule_binding','rendering_version','native_roof_programs').merge('parameters'=>design, 'path'=>path, 'part_id'=>original_id,
          'material_map'=>material_map, 'placement'=>placement(reference), 'dimensions'=>dimensions, 'inherited_dimensions'=>inherited, 'projection'=>projection)
        definition.set_attribute(DICT, 'source', JSON.generate(binding))
        definition.set_attribute('AlmaSketchupMCP', 'native_procedure_type', kind)
        definition.set_attribute('AlmaSketchupMCP', 'native_procedure_version', 1)
        parameters = design.merge(dimensions).merge(OVERRIDES=>'[]')
        if kind==ROOT
          parameters[BAY_ACTIONS]='[]'
        else
          parameters.delete('side_bay_pairs')
        end
        AlmaSketchupMCP.checked_native_generation(definition,kind,parameters) { definition.attach_procedure(kind,parameters) }
        raise "YF procedure failed to attach to #{original_id}" unless definition.procedural?
      end
      root
    end

    def placement(reference)
      return {} unless reference
      reference.select { |key,_| %w[origin transform].include?(key) }
    end

    # Original YF placements use translation, planar rotation and/or a native
    # affine matrix. Normalized tile prototypes encode their actual pitch and
    # scale on the placement; retain those changes on an edited occurrence.
    def placement_transform(reference)
      transform = reference.fetch('transform', {})
      unknown = transform.keys - %w[rotateZ matrix]
      raise ArgumentError, "Unknown YF placement transform #{unknown}" unless unknown.empty?
      local = if transform['matrix']
                AlmaSketchupMCP.geometry_edit_matrix(transform['matrix'])
              elsif transform['rotateZ']
                Geom::Transformation.rotation(ORIGIN, Z_AXIS, transform['rotateZ'].to_f.degrees)
              else
                Geom::Transformation.new
              end
      origin = reference.fetch('origin', [0,0,0]).map { |coordinate| coordinate / 25.4 }
      Geom::Transformation.translation(origin) * local
    end

    def native_params(definition)
      definition.get_procedure_parameters.transform_keys(&:to_s)
    end

    # A shared definition can occur at multiple paths. Traverse each edited
    # branch at its occurrence, while memoizing the absence of local changes.
    def edited_descendants(definition, authored, cache = {})
      return cache.fetch(definition) if cache.key?(definition)
      if TimberLinearProcedures.modified?(definition)
        raise ArgumentError, "屋面构件 #{definition.name} 的原生阵列或扫掠已有手工修改，请先处理该构件"
      end
      changed = []
      definition.control_entities.grep(Sketchup::ComponentInstance).each do |child|
        part = child.definition
        raw = part.get_attribute(DICT, 'source')
        next unless raw
        dim = JSON.parse(raw).fetch('dimensions', {})
        p = native_params(part)
        defaults = authored.merge(dim)
        delta = p.select { |key,value| defaults.key?(key) && value != defaults[key] }
        locals = read_overrides(p.fetch(OVERRIDES, '[]'))
        nested = edited_descendants(part, authored, cache)
        changed << { key:child.name, parameters:delta, locals:locals, children:nested } unless delta.empty? && locals.empty? && nested.empty?
      end
      cache[definition] = changed
    end

    # Output variants have their own installed procedure after a parent rule
    # edit. Capture subsequent native edits on those variants by the actual
    # occurrence path before the next regeneration replaces the output.
    def projected_edits(definition)
      cache = {}
      visit = lambda do |entities|
        rows = []
        entities.grep(Sketchup::ComponentInstance).each do |instance|
          child = instance.definition
          unless cache.key?(child)
            if TimberLinearProcedures.modified?(child)
              raise ArgumentError, "屋面构件 #{child.name} 的原生阵列或扫掠已有手工修改，请先处理该构件"
            end
            raw = child.get_attribute(DICT, 'source')
            source = JSON.parse(raw) if raw
            unless raw && source['projection']
              # A user can make an original roof member unique in the generated
              # hierarchy. Check nested programs before replacing this output.
              visit.call(child.entities) if raw && source['native_roof_programs']
              cache[child] = nil
              next
            end
            values = native_params(child)
            defaults = source.fetch('parameters').merge(source.fetch('dimensions',{}))
            patch = values.select { |key,v| defaults.key?(key) && v != defaults[key] }
            nested = visit.call(child.entities)
            inherited = JSON.parse(child.get_attribute(DICT,'projected_edits','[]'))
            direct = read_overrides(values.fetch(OVERRIDES,'[]'))
            cache[child] = [patch, inherited + direct + nested]
          end
          result = cache.fetch(child)
          next unless result
          patch, nested = result
          rows << { 'path'=>[instance.name], 'parameters'=>patch } unless patch.empty?
          nested.each { |row| rows << row.merge('path'=>[instance.name]+row.fetch('path')) }
        end
        rows
      end
      visit.call(definition.entities)
    end

    def merge_overrides(rows)
      rows.each_with_object({}) do |row, combined|
        path = row.fetch('path')
        combined[path] = (combined[path] || {}).merge(row.fetch('parameters'))
      end.map { |path, parameters| { 'path'=>path, 'parameters'=>parameters } }
    end

    # Flatten accepted local values from source controls and projected outputs
    # to the stable, source-owned placement paths used by the rule graph.
    def nested_override_rows(entries, prefix = [])
      entries.flat_map do |entry|
        path = prefix + [entry.fetch(:key)]
        rows = []
        values = entry.fetch(:parameters)
        rows << { 'path'=>path, 'parameters'=>values } unless values.empty?
        entry.fetch(:locals).each do |local|
          rows << { 'path'=>path + local.fetch('path'), 'parameters'=>local.fetch('parameters') }
        end
        rows + nested_override_rows(entry.fetch(:children), path)
      end
    end

    def bay_edit_inventory(definition, source=nil, values=nil)
      source ||= JSON.parse(definition.get_attribute(DICT,'source'))
      values ||= native_params(definition)
      controls = nested_override_rows(edited_descendants(definition, source.fetch('parameters')))
      previous = JSON.parse(definition.get_attribute(DICT,'projected_edits','[]'))
      implicit = merge_overrides(controls + previous + projected_edits(definition))
      rows = merge_overrides(implicit + read_overrides(values.fetch(OVERRIDES,'[]')))
      { 'source_id'=>source.fetch('id'), 'rule_binding'=>source.fetch('rule_binding'), 'rows'=>rows, 'implicit_rows'=>implicit,
        'applied_actions'=>JSON.parse(definition.get_attribute(DICT,'applied_bay_actions','[]')),
        'from_pairs'=>definition.get_attribute(DICT,'last_bay_pairs',source.fetch('parameters').fetch('side_bay_pairs',2)) }
    end

    def override_tree(rows)
      root = {}
      rows.each do |row|
        branch=root
        entry=nil
        row.fetch('path').each do |key|
          entry=branch[key] ||= {key:key,parameters:{},locals:[],children:{}}
          branch=entry.fetch(:children)
        end
        entry[:parameters]=row.fetch('parameters')
      end
      expand=lambda { |branch| branch.values.map { |entry| entry.merge(children:expand.call(entry[:children])) } }
      expand.call(root)
    end

    def override_preview(recipe, scope, rows)
      conflicts = []
      retained = []
      unless rows.empty?
        parts = YfDianGraph.index(recipe)
        fields = recipe.fetch('native_member_fields', {})
        merge_overrides(rows).each do |row|
          path = scope + row.fetch('path')
          begin
            part, = YfDianGraph.resolve(parts, recipe.fetch('root_id'), path)
            source_id = part.fetch('yf_source_part_id', part.fetch('id'))
            supported = part.fetch('yf_dimensions') { fields.fetch(source_id,{}) }
            missing = (row.fetch('parameters').keys & DIMENSIONS.keys) - supported.keys
            if missing.empty?
              retained << row
            else
              conflicts << row.merge('reason'=>'member_fields_changed', 'missing_fields'=>missing)
            end
          rescue ArgumentError, KeyError
            conflicts << row.merge('reason'=>'occurrence_removed_or_ambiguous')
          end
        end
      end
      { 'retained'=>retained, 'conflicts'=>conflicts }
    end

    def for_occurrence(source, original, path, effective, patch)
      design = effective.merge(patch.select { |key,_| FIELDS.key?(key) })
      candidate = design == effective ? original : compile(source, design)
      dimensions = patch.select { |key,_| DIMENSIONS.key?(key) }
      return candidate if dimensions.empty?
      part, = YfDianGraph.resolve(YfDianGraph.index(candidate), candidate.fetch('root_id'), path)
      id = part.fetch('yf_source_part_id', part.fetch('id'))
      compile(source, design, { id=>dimensions })
    end

    def apply_edits(source, recipe, scope, effective, locals, children)
      replacements = locals.map do |row|
        path = scope + row.fetch('path')
        { path:path, recipe:for_occurrence(source, recipe, path, effective, row.fetch('parameters')) }
      end
      children.each do |entry|
        path = scope + [entry.fetch(:key)]
        values = effective.merge(entry.fetch(:parameters).select { |key,_| FIELDS.key?(key) })
        candidate = for_occurrence(source, recipe, path, effective, entry.fetch(:parameters))
        candidate = apply_edits(source, candidate, path, values, entry.fetch(:locals), entry.fetch(:children))
        replacements << { path:path, recipe:candidate }
      end
      YfDianGraph.replace_subtrees(recipe, replacements).first
    end

    # Attaching a child procedure invokes SketchUp's ProcedureManager again.
    # Keep registration outside its parent run callback. The Gateway drains the
    # work in the original transaction; direct Entity Info edits use a UI tick.
    def queue_projection(definition, recipe, path, source, retained, copied_programs)
      @pending_projections ||= {}
      expected = definition.entities.to_a
      @pending_projections[definition] = [recipe, path, source, retained, copied_programs, expected]
      return if (Thread.current[:alma_native_generation_stack] || []).any? { |frame| frame[:definition] == definition }
      return unless defined?(UI) && UI.respond_to?(:start_timer)
      UI.start_timer(0, false) do
        next unless @pending_projections[definition]&.last.equal?(expected)
        unless definition.valid? && expected.all?(&:valid?)
          @pending_projections.delete(definition)
          next
        end
        begin
          AlmaSketchupMCP.with_atomic_model_transaction(definition.model, 'Bind timber component parameters') do
            finish_projection!(definition)
            { 'bound' => true }
          end
        rescue StandardError => error
          definition.instance_variable_set(:@alma_last_generation_error,
            { 'family'=>ROOT, 'phase'=>'post_generation_binding', 'message'=>error.message })
        end
      end
    end

    def discard_projection(definition)
      @pending_projections && @pending_projections.delete(definition)
    end

    def finish_projection!(definition)
      pending = discard_projection(definition)
      return unless pending
      recipe, path, source, retained, copied_programs, expected = pending
      raise 'Regenerated timber output changed before its family binding' unless definition.entities.to_a == expected
      attach_tree(definition, recipe, path, source, source.fetch('material_map'), projection:true, retained:retained, copied_programs:copied_programs)
    end

    # Local overrides fork the addressed branch in the recipe. Keep the other
    # input definitions, including their native programs and material bindings.
    # Index edges by parent and occurrence so a shared window can still fork.
    def local_control_children(definition, recipe, source)
      parts = YfDianGraph.index(recipe)
      children = {}
      retained = {}
      visit = lambda do |parent, part|
        physical = parent.control_entities.grep(Sketchup::ComponentInstance).group_by(&:name)
        part.fetch('assembly').fetch('children').each do |edge|
          child = parts.fetch(edge.fetch('part_id'))
          next unless child['assembly']
          name = YfDianGraph.occurrence(edge)
          matches = physical[name]
          next unless matches&.one?
          control = matches.first.definition
          binding = control.get_attribute(DICT, 'source')
          next unless binding && control.procedural?
          bound = JSON.parse(binding)
          next unless control.get_attribute('AlmaSketchupMCP', 'native_procedure_type') == family(child.fetch('role'), bound.fetch('dimensions', {}))
          next unless bound['part_id'] == child.fetch('yf_source_part_id', child['id']) &&
            SOURCE_BINDING_FIELDS.all? { |key| bound[key] == source[key] }
          if child.key?('yf_source_part_id')
            visit.call(control, child)
          else
            (children[part.fetch('id')] ||= {})[name] = control
            retained[control] = true
          end
        end
      end
      visit.call(definition, parts.fetch(recipe.fetch('root_id')))
      [children, retained]
    end

    # A new whole-hall design still needs new procedure shells and parameters.
    # When a member's complete authored shape/finish is identical, its raw
    # input groups (including native tile/sweep programs) can stay shared.
    def unchanged_leaf_inputs(root, recipe, source)
      original = YfDianGraph.index(compile(source, source.fetch('parameters'), {}))
      desired = YfDianGraph.index(recipe)
      eligible = {}
      desired.each do |id, part|
        next unless part['assembly'] && original[id] == part
        edges = part.fetch('assembly').fetch('children')
        next if edges.empty?
        eligible[id] = true if edges.all? do |edge|
          leaf = desired.fetch(edge.fetch('part_id'))
          leaf['shape'] && original[leaf.fetch('id')] == leaf
        end
      end
      return {} if eligible.empty?

      inputs = {}
      seen = {}
      pending = [root]
      until pending.empty?
        parent = pending.pop
        parent.control_entities.grep(Sketchup::ComponentInstance).each do |occurrence|
          member = occurrence.definition
          next if seen[member]
          seen[member] = true
          raw = member.get_attribute(DICT, 'source')
          next unless raw && member.procedural?
          bound = JSON.parse(raw)
          next unless SOURCE_BINDING_FIELDS.all? { |key| bound[key] == source[key] }
          id = bound.fetch('part_id')
          part = original[id]
          next unless part && member.get_attribute('AlmaSketchupMCP', 'native_procedure_type') == family(part.fetch('role'), bound.fetch('dimensions', {}))
          if eligible.key?(id)
            # Explicitly made-unique siblings with the same source ID may
            # contain different hand edits. Render that ID from the rule.
            inputs[id] = inputs.key?(id) ? nil : member
          else
            pending << member if member.control_entities.length.positive?
          end
        end
      end
      inputs.compact
    end

    def regenerate(definition, supplied)
      source = JSON.parse(definition.get_attribute(DICT, 'source') || raise('Missing YF source binding'))
      dimensions = source.fetch('dimensions', {})
      local = supplied.select { |key,value| DIMENSIONS.key?(key) && dimensions[key] != value }
      raise ArgumentError, 'Local dimension does not apply to this member' unless (local.keys - dimensions.keys).empty?
      parameters = source.fetch('parameters').merge(supplied.select { |key,_| FIELDS.key?(key) })
      local_edits = read_overrides(supplied.fetch(OVERRIDES,'[]'))
      previous_edits = JSON.parse(definition.get_attribute(DICT,'projected_edits','[]'))
      if TimberLinearProcedures.modified?(definition)
        raise ArgumentError, "屋面构件 #{definition.name} 的原生阵列或扫掠已有手工修改，请先处理该构件"
      end
      carried_edits = merge_overrides(previous_edits + projected_edits(definition))
      path = source.fetch('path')
      authored_pairs = source.fetch('parameters').fetch('side_bay_pairs',2)
      pairs = parameters.fetch('side_bay_pairs',2)
      raise ArgumentError, '请在整殿上成对增减开间' if !path.empty? && pairs != authored_pairs
      from_pairs = definition.get_attribute(DICT,'last_bay_pairs',authored_pairs)
      use_bay_actions = path.empty? && (from_pairs != pairs || definition.get_attribute(DICT,'applied_bay_actions','[]') != '[]' || supplied.fetch(BAY_ACTIONS,'[]') != '[]')
      if !use_bay_actions && parameters == source['parameters'] && local_edits.empty? && local.empty? && carried_edits.empty?
        # Copy native inputs across collections, preserving the exact physical
        # hierarchy, materials, transformations and shared child definitions.
        definition.entities.clear!
        definition.entities.add_copy(definition.control_entities.to_a, transform:Geom::Transformation.new)
        return true
      end
      physical_edits = source.fetch('inherited_dimensions',{}).merge(local)
      input = bay_edit_inventory(definition,source,supplied).merge('actions'=>supplied.fetch(BAY_ACTIONS,'[]')) if use_bay_actions
      recipe = compile(source, parameters, physical_edits.empty? ? {} : {source.fetch('part_id')=>physical_edits},bay_edit:input)
      local_rows = merge_overrides(carried_edits + local_edits)
      if use_bay_actions
        decision = recipe.fetch('yf_bay_preview')
        raise ArgumentError, '请先处理受影响的构件：' + JSON.generate(decision.fetch('conflicts')) unless decision.fetch('conflicts').empty?
        descendants = override_tree(decision.fetch('retained'))
        local_rows = []
      else
        descendants = edited_descendants(definition, source['parameters'])
      end
      preview = override_preview(recipe, path, local_rows + nested_override_rows(descendants))
      unless preview.fetch('conflicts').empty?
        raise ArgumentError, 'YF modified occurrences require a decision: ' + JSON.generate(preview.fetch('conflicts'))
      end
      recipe = apply_edits(source, recipe, path, parameters, local_rows, descendants)
      selected, ref = YfDianGraph.resolve(YfDianGraph.index(recipe), recipe.fetch('root_id'), path)
      previous = source.fetch('placement')
      current = placement(ref)
      delta = placement_transform(previous).inverse * placement_transform(current) unless current == previous
      children, retained = if path.empty? && !use_bay_actions && parameters == source['parameters'] && physical_edits.empty?
                             local_control_children(definition, recipe, source)
                           else
                             [{}, {}]
                           end
      leaf_inputs = path.empty? && parameters != source['parameters'] ? unchanged_leaf_inputs(definition, recipe, source) : {}
      copied_programs = leaf_inputs.select { |_id, member| member.get_attribute(TimberLinearProcedures::DICT, 'has_rules') }
      TimberPartGraph.render(definition, recipe, part_id:selected.fetch('id'), material_map:source.fetch('material_map'),
        procedure_output:true, retained_children:children, retained_leaf_inputs:leaf_inputs)
      queue_projection(definition, recipe, path, source, retained, copied_programs)
      definition.entities.transform_entities(delta, definition.entities.to_a) if delta
      definition.set_attribute(DICT, 'projected_edits', JSON.generate(carried_edits))
      if use_bay_actions
        definition.set_attribute(DICT,'last_bay_pairs',pairs)
        definition.set_attribute(DICT,'applied_bay_actions',JSON.generate((input.fetch('applied_actions') + decision.fetch('resolved')).uniq))
      end
      true
    end

    # The native inspector edits a definition. For a single member, apply the
    # chosen dimensions to the same occurrence override the Agent uses.
    def selected_member(model)
      return unless model && model.selection.length == 1
      picked = model.selection.first
      return unless picked.is_a?(Sketchup::ComponentInstance) && picked.definition.procedural?
      family_id = picked.definition.get_attribute('AlmaSketchupMCP', 'native_procedure_type').to_s
      return unless family_id.start_with?(PREFIX + 'member.')
      return if (schema(family_id).keys & DIMENSIONS.keys & native_params(picked.definition).keys).empty?
      picked
    end

    def displayed_member(holder, steps)
      steps.reduce(holder) do |parent, name|
        matches = parent.definition.entities.grep(Sketchup::ComponentInstance).select { |member| member.name == name }
        raise ArgumentError, "当前装配找不到唯一构件 #{name}" unless matches.one?
        matches.first
      end
    end

    def edit_selected_member(model, picked)
      raise ArgumentError, '请重新选择构件' unless model == Sketchup.active_model && picked == selected_member(model)
      path = Array(model.active_path) + [picked]
      raise ArgumentError, '所选构件或其上层组件已锁定' if path.any?(&:locked?)
      holder_index = path.index do |entry|
        entry.definition.get_attribute('AlmaSketchupMCP','native_procedure_type').to_s.start_with?(PREFIX)
      end
      holder = path.fetch(holder_index)
      holder_pid_path = path.take(holder_index + 1).map(&:persistent_id).join('.')
      steps = path.drop(holder_index + 1).map(&:name)
      current = displayed_member(holder, steps)
      kind = picked.definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
      raise ArgumentError, '当前构件类型已改变' unless current.definition.get_attribute('AlmaSketchupMCP','native_procedure_type') == kind
      values = native_params(current.definition)
      fields = schema(kind).keys & DIMENSIONS.keys & values.keys
      raise ArgumentError, '当前构件缺少可读尺寸' if fields.empty?
      before = values.slice(*fields)
      answer = UI.inputbox(fields.map { |key| DIMENSIONS.fetch(key) }, fields.map { |key| before.fetch(key) }, "仅编辑此构件 · #{picked.name}")
      return unless answer
      patch = fields.zip(answer).to_h.reject { |key,value| before[key] == value }
      return if patch.empty?
      AlmaSketchupMCP.validate_native_family_parameters(kind, patch)

      # Closing the native edit context can regenerate its output. Resolve the
      # holder by occurrence again, then recheck the values shown in the dialog.
      raise ArgumentError, '当前模型或所选构件已改变' unless model == Sketchup.active_model && picked == selected_member(model) && path == Array(model.active_path) + [picked]
      model.active_path = nil if model.active_path
      rebound = model.instance_path_from_pid_path(holder_pid_path)
      raise ArgumentError, '所选构件的位置已改变' unless model == Sketchup.active_model && rebound&.valid?
      holder = rebound.to_a.last
      current = displayed_member(holder, steps)
      raise ArgumentError, '构件尺寸已改变，请重新打开' unless current.definition.get_attribute('AlmaSketchupMCP','native_procedure_type') == kind && native_params(current.definition).slice(*fields) == before
      parameters = patch
      unless steps.empty?
        existing = read_overrides(native_params(holder.definition).fetch(OVERRIDES,'[]'))
        row = { 'path'=>steps, 'parameters'=>patch }
        parameters = { OVERRIDES => JSON.generate(merge_overrides(existing + [row])) }
      end
      operation = { 'op'=>'native_procedure_update', 'entity_path'=>"pid:#{holder_pid_path}",
        'instance_policy'=>'single', 'parameters'=>parameters }
      AlmaSketchupMCP.with_atomic_model_transaction(model, '仅编辑此营造法式构件') do
        updated = AlmaSketchupMCP.apply_native_procedure(model, operation, results:[])
        actual = native_params(displayed_member(updated, steps).definition)
        raise '构件新尺寸未通过回读' unless patch.all? { |key,value| actual[key] == value }
        { 'updated_path'=>steps, 'dimensions'=>patch }
      end
    end

    def add_member_menu(menu)
      model = Sketchup.active_model
      picked = selected_member(model)
      return unless picked
      menu.add_item('仅编辑此构件的尺寸') do
        begin
          edit_selected_member(model, picked)
        rescue StandardError => error
          UI.messagebox(error.message)
        end
      end
      menu.add_item('编辑共享定义（图元信息）') do
        if model == Sketchup.active_model && picked == selected_member(model)
          UI.show_inspector('EntityInfo')
        end
      end
    end

    if defined?(Sketchup::Procedure) && Sketchup.respond_to?(:register_procedure)
      if defined?(UI) && UI.respond_to?(:add_context_menu_handler) && !@member_menu
        UI.add_context_menu_handler { |menu| add_member_menu(menu) }
        @member_menu = true
      end

      class Family < Sketchup::Procedure
        prepend AlmaSketchupMCP::NativeProcedureCallbackMonitor

        def initialize(id, title)
          @family_id = id
          super(id:id, description:title, version:1)
        end
        def declare_params_and_ui(_args)
          YfDianProcedures.schema(@family_id).transform_values do |spec|
            { 'label'=>spec.fetch('label'), 'widgetType'=>'text',
              'valueType'=>{'number'=>'float','integer'=>'int','string'=>'string'}.fetch(spec['type']),
              'minValue'=>spec['minimum'], 'maxValue'=>spec['maximum'] }.compact
          end.to_json
        end
        def validate(args)
          p = args.fetch(:parameters).transform_keys(&:to_s)
          AlmaSketchupMCP.validate_native_family_parameters(@family_id, p, complete:true)
          YfDianProcedures.read_overrides(p.fetch(OVERRIDES,'[]'))
          true
        rescue StandardError => e
          [{ title:'营造法式参数', description:e.message }]
        end
        def run(args)
          YfDianProcedures.regenerate(args.fetch(:definition), args.fetch(:parameters).transform_keys(&:to_s))
        rescue StandardError => e
          [{ title:'营造法式生成失败', description:e.message }]
        end
      end
      ([ROOT] + SECTIONS.values.map { |key| PREFIX + 'assembly.' + key } + MEMBER_NAMES.map { |key| PREFIX + 'member.' + key }).each do |id|
        next if AlmaSketchupMCP.native_procedure_family_catalog.key?(id)
        title = TITLES.fetch(id.split('.').last)
        AlmaSketchupMCP.register_native_procedure_family(id:id, version:1, name:title, description:"营造法式 · #{title}",
          control_geometry:'原 PartGraph 的构件实体与稳定实例名。', parameters:schema(id), procedure:Family.new(id,title))
      end
    end
  end
end
