# frozen_string_literal: true

module AlmaSketchupMCP
  # Existing geometry primitives obtain materials and nested definitions from
  # the request model. Native UI callbacks need the same document binding.
  def self.with_timber_output_model(model)
    previous = @queue_request_model
    raise 'Timber procedure belongs to a different document' if previous && !previous.equal?(model)
    @queue_request_model = model
    yield
  ensure
    @queue_request_model = previous
  end

  def self.with_empty_timber_entities(entities)
    previous = @definition_creation_identity_index
    @definition_creation_identity_index = { entities: entities, ids: {}, names: {} }
    yield
  ensure
    @definition_creation_identity_index = previous
  end

  class TimberPartGraph
    SHAPES = %w[box cylinder profile_extrude mesh lofted_solid pipe_between_points].freeze
    DICTIONARY = 'AlmaTimberRules'

    def self.render(definition, recipe, part_id: recipe.fetch('root_id'), children: {}, material_map: {}, procedure_output: false, retained_children: {}, retained_leaf_inputs: {})
      new(definition, recipe, children, material_map, retained_children, retained_leaf_inputs).render(part_id, procedure_output: procedure_output)
    end

    def initialize(definition, recipe, children, material_map, retained_children = {}, retained_leaf_inputs = {})
      @root = definition
      @model = definition.model
      @recipe = recipe
      @parts = recipe.fetch('parts').to_h { |part| [part.fetch('id'), part] }
      @children = children
      @retained_children = retained_children
      @retained_leaf_inputs = retained_leaf_inputs
      @material_map = material_map
      @made = {}
      @visiting = {}
    end

    def render(id, procedure_output: false)
      previously_used = owned_definitions(@root.entities) unless procedure_output
      AlmaSketchupMCP.with_timber_output_model(@model) do
        @recipe.fetch('materials').each do |spec|
          name = @material_map.fetch(spec.fetch('name'), spec.fetch('name'))
          AlmaSketchupMCP.ensure_material(name, spec['color']) unless @model.materials[name]
        end
        if procedure_output
          # The framework owns this run. Publish into its own output collection,
          # without exploding a staging group or deleting shared DefinitionList
          # entries while ProcedureManager is notifying listeners.
          @root.entities.clear!
          fill_empty(@root.entities, @parts.fetch(id))
          raise 'Empty native timber output' if @root.entities.length.zero?
          return true
        end
        old_output = @root.entities.to_a
        stage = @root.entities.add_group
        begin
          fill_empty(stage.entities, @parts.fetch(id))
          raise 'Empty native timber output' if stage.entities.length.zero?
          @root.entities.erase_entities(old_output) unless old_output.empty?
          raise 'SketchUp refused to publish the timber geometry' unless stage.explode
        ensure
          stage.erase! if stage.valid?
          remove_unused(previously_used + @made.values.reverse)
        end
      end
      true
    end

    private

    def fill_empty(entities, part)
      template = @retained_leaf_inputs[part.fetch('id')]
      if template
        # Copy the native input occurrences into a new parameterized shell.
        # Their definitions carry the same verified authored shape and finish.
        entities.add_copy(template.control_entities.to_a, transform: Geom::Transformation.new)
      else
        AlmaSketchupMCP.with_empty_timber_entities(entities) { fill(entities, part) }
      end
    end

    def fill(entities, part)
      id = part.fetch('id')
      raise 'Recursive timber part graph' if @visiting[id]
      @visiting[id] = true
      if part['shape']
        add_shape(entities, part)
      else
        part.fetch('assembly').fetch('children').each do |ref|
          child_id = ref.fetch('part_id')
          key = ref.fetch('instance_id', child_id)
          child = @parts.fetch(child_id)
          override = @children[key] || @children[child_id] || @retained_children.dig(id, key)
          if !override && child['shape']
            add_shape(entities, child)
            next
          end
          definition = override || static_definition(child)
          raise 'Foreign or recursive timber component' unless definition.model == @model && definition != @root
          AlmaSketchupMCP.add_component_instance_to_entities(entities, @model, {
            'name' => key, 'id' => key, 'definition' => definition.name,
            'origin' => ref.fetch('origin', [0, 0, 0]), 'transform' => ref.fetch('transform', {}), 'qa' => part_qa(child)
          })
        end
      end
    ensure
      @visiting.delete(id)
    end

    def part_qa(part)
      qa = { 'part_id' => part.fetch('id'), 'role' => part['role'] || part['type'],
             'intent' => part['intent'] || part['feature_intent'] || part['type'],
             'evidence_status' => part.fetch('evidence_status', 'needs_review'),
             'fallback_state' => part.fetch('fallback_state', 'needs_review') }
      qa['parent_part_id'] = part['parent'] if part['parent']
      qa['evidence_sources'] = part['evidence_sources'] if part['evidence_sources']
      qa.merge(part.fetch('qa', {}))
    end

    def add_shape(entities, part)
      shape = part.fetch('shape')
      primitive = shape.fetch('primitive')
      raise "Unknown timber primitive: #{primitive}" unless SHAPES.include?(primitive)
      params = shape.fetch('parameters').merge('op' => primitive, 'id' => part.fetch('id'), 'name' => part.fetch('name'), 'qa' => part_qa(part))
      material = params['material'] || part['material']
      params['material'] = @material_map.fetch(material, material) if material
      AlmaSketchupMCP.apply_component_definition_operation(entities, params, @root.name)
    end

    def static_definition(part)
      id = part.fetch('id')
      raise 'Recursive timber definition reference' if @visiting[id]
      return @made[id] if @made.key?(id)
      definition = @model.definitions.add(id)
      @made[id] = definition
      definition.set_attribute(DICTIONARY, 'generated', true)
      fill_empty(definition.entities, part)
      definition
    end

    def owned_definitions(entities)
      found = {}
      pending = entities.grep(Sketchup::ComponentInstance).map(&:definition)
      until pending.empty?
        definition = pending.pop
        next if found.key?(definition) || definition.get_attribute(DICTIONARY, 'generated') != true
        found[definition] = true
        pending.concat(definition.entities.grep(Sketchup::ComponentInstance).map(&:definition))
      end
      found.keys
    end

    def remove_unused(candidates)
      # Shared static definitions may stay live until their last generated
      # parent is released. Never purge other components in the model.
      pending = candidates.uniq
      loop do
        unused, pending = pending.partition { |d| d.valid? && d.instances.empty? }
        break if unused.empty?
        unused.each { |d| @model.definitions.remove(d) if d.valid? }
      end
    end
  end
end
