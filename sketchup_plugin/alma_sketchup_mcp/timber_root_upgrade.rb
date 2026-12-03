# frozen_string_literal: true

module AlmaSketchupMCP
  module TimberRootUpgrade
    extend self
    TYPES = { 'traditional_assembly' => 'alma.timber.assembly', 'traditional_timber' => 'alma.timber.yf_dian.hall' }.freeze
    SOURCE_KEYS = %w[task rendering_version rule_binding materials root_reference definition_name subtree_digest model_revision source_record_hash].freeze

    # Called inside the reviewed edit transaction before make_unique changes any
    # definitions. Recheck the geometry behind the captured logical root.
    def verify!(model, target, operation)
      source = operation.fetch('timber_source')
      task = source.fetch('task')
      member = source['member']
      path = operation['entity_path'].to_s
      if member
        generic = task.fetch('kind') == 'traditional_assembly'
        kind = operation.fetch('procedure_type')
        fields = generic ? %w[part_id placement_path slot] : %w[part_id placement_path]
        raise ArgumentError, 'Invalid member conversion binding' unless member.is_a?(Hash) && member.keys.sort == fields &&
          member['placement_path'].is_a?(Array) && member['placement_path'].size.between?(1,64) &&
          member['placement_path'].all? { |step| step.is_a?(String) && !step.empty? } &&
          path.match?(/\Apid:[1-9]\d*(?:\.[1-9]\d*)+\z/) && path.split('.').size == member['placement_path'].size+1 &&
          (generic ? kind.start_with?('alma.timber.generic.') : task['kind']=='traditional_timber' && kind.match?(/\Aalma\.timber\.yf_dian\.(assembly|member)\./))
      else
        raise ArgumentError, 'Invalid timber root binding' unless TYPES.fetch(task.fetch('kind')) == operation['procedure_type'] && path.match?(/\Apid:[1-9]\d*\z/)
      end
      raise ArgumentError, 'Invalid timber conversion source' unless source.keys.sort == (SOURCE_KEYS + (member ? ['member'] : [])).sort &&
        operation['instance_policy'] == 'single' && source['rule_binding'].is_a?(Hash) &&
        %w[source_record_hash model_revision subtree_digest].all? { |key| source[key].to_s.match?(/\Asha256:[a-f0-9]{64}\z/) }
      if member
        original=model.instance_path_from_pid_path(path.delete_prefix('pid:'))
        raise 'Selected timber placement path changed' unless original && original.valid? &&
          original.to_a.last.equal?(target) && original.to_a.drop(1).map(&:name)==member['placement_path']
      end
      raise 'Original timber root binding changed' unless target.definition.name == source['definition_name'] &&
        AlmaSketchupMCP.entity_id(target) == source['root_reference'] && !target.definition.procedural?
      # The graph below covers controls and procedural output. The catalog's
      # display summaries do not participate in the revision or subtree guard.
      snapshot = AlmaSketchupMCP.snapshot(model, include_detail_evidence: false, native_detail: :revision)
      graph = AlmaSketchupMCP.model_revision_merkle_graph(model, snapshot)
      revision = AlmaSketchupMCP.session_model_revision_report(model, snapshot, merkle_graph: graph)
      key = "persistent_id:#{AlmaSketchupMCP.entity_persistent_id(target.definition)}"
      raise 'Original timber revision or subtree changed' unless revision['complete'] &&
        revision['model_revision'] == source['model_revision'] && graph.fetch('definition_reports').dig(key, 'digest') == source['subtree_digest']
      true
    end

    # A unique root can still contain shared definitions. Keep repeated
    # occurrences inside this root sharing one private component definition.
    # Groups have no definition= API, so isolate their occurrences individually.
    # Owners in different frame/roof assemblies can all belong to this same
    # selected root. Follow the reverse instance graph before copying the
    # underlying geometry. An unplaced, external, or unresolved owner precludes
    # reuse. Keep this cache local to the conversion.
    def private_to_root?(definition, ownership, checking = {})
      return ownership.fetch(definition) if ownership.key?(definition)
      return false unless definition.respond_to?(:instances)
      raise 'Cyclic timber control definitions' if checking[definition]

      checking[definition] = true
      owners = definition.instances
      ownership[definition] = !owners.empty? && owners.all? do |instance|
        instance.respond_to?(:parent) && private_to_root?(instance.parent, ownership, checking)
      end
      checking.delete(definition)
      ownership.fetch(definition)
    end

    def isolate_children!(definition, copies = {}, visited = {}, active = {}, ownership = { definition => true })
      raise 'Cyclic timber control definitions' if active[definition]
      return if visited[definition]
      active[definition] = true
      definition.entities.each do |child|
        next unless child.is_a?(Sketchup::ComponentInstance) || child.is_a?(Sketchup::Group)
        original = child.definition
        raise 'A timber control is locked or already procedural' if child.locked? || original.procedural?
        if copies.key?(original) && child.respond_to?(:definition=)
          child.definition = copies.fetch(original) unless child.definition.equal?(copies.fetch(original))
        elsif !private_to_root?(original, ownership)
          child.make_unique
          raise 'Failed to isolate a shared timber control' if child.definition.equal?(original)
          copies[original] = child.definition if child.respond_to?(:definition=)
          ownership[child.definition] = true
        end
        isolate_children!(child.definition, copies, visited, active, ownership)
      end
      active.delete(definition)
      visited[definition] = true
    end

    def attach!(model, target, operation)
      source = operation.fetch('timber_source')
      definition = target.definition
      raise 'The selected timber root still has other owners' unless definition.instances == [target]
      task, materials = source.values_at('task','materials')
      raise 'The original timber material table is missing' unless materials.is_a?(Hash) && !materials.empty?
      palette = lambda do |recipe|
        if task['kind'] == 'traditional_assembly'
          raise 'The generic timber rule package changed' unless recipe['rule_binding'] == source['rule_binding'] &&
            recipe.dig('provenance','rendering_version') == source['rendering_version']
        end
        used = recipe.fetch('parts').flat_map { |p| [p['material'], p.dig('shape','parameters','material')] }.compact.uniq
        raise 'Original timber materials differ from the captured palette' unless used.all? { |name| materials[name] && model.materials[materials[name]] }
      end
      isolate_children!(definition)
      member = source['member']
      if task['kind'] == 'traditional_assembly'
        if member
          recipe = TimberRuleCompiler.compile(task)
          palette.call(recipe)
          slot = recipe.fetch('native_slots').find { |s| s['id']==member['slot'] && s['part_id']==member['part_id'] }
          raise 'Original timber member differs from the bound slot' unless slot &&
            [slot.fetch('placement')['instance_id'] || slot['part_id']] == member['placement_path'] &&
            TimberGenericFields.id(slot['family'])==operation['procedure_type']
          target.definition = TimberGenericProcedures.native_member(model,task,recipe,slot,static_definition:definition,material_map:materials)
          actual=TimberGenericProcedures.read_params(target.definition)
          expected=TimberGenericFields.member_params(task,recipe,slot)
          raise 'Converted timber member parameters differ from the original rule' unless expected.all? { |k,v| actual[k]==v }

        else
          TimberGenericProcedures.initialize_root!(definition,task,materials,&palette)
        end
      else
        input=task.merge('rule_binding'=>source['rule_binding'],'rendering_version'=>source['rendering_version'])
        input['part_path']=member.fetch('placement_path') if member
        YfDianProcedures.attach_hall!(definition,input,materials,existing_instance:target) do |recipe|
          palette.call(recipe)
          if member
            part, = YfDianGraph.resolve(YfDianGraph.index(recipe),recipe.fetch('root_id'),member.fetch('placement_path'))
            dimensions=recipe.fetch('native_member_fields').fetch(part['id'],{})
            raise 'Selected YF member differs from the captured rule' unless part['id']==member['part_id'] &&
              YfDianProcedures.family(part['role'],dimensions)==operation['procedure_type']
          end
        end
      end
    end
  end
end
