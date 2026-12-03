# frozen_string_literal: true

module AlmaSketchupMCP
  # Substitute a native straight repeat or sweep inside its existing PartGraph
  # member. The solver's mesh stays authoritative for every published vertex.
  module TimberLinearProcedures
    extend self
    DICT = 'AlmaTimberLinear'

    def for_member(recipe, member_id)
      declarations = recipe.fetch('native_linear_members', {})
      return {} if declarations.empty?
      member = recipe.fetch('parts').find { |part| part['id'] == member_id }
      ids = member.fetch('assembly').fetch('children').map { |child| child.fetch('part_id') }
      declarations.select { |id, _| ids.include?(id) }
    end

    def subtract(a, b)
      a.zip(b).map { |x, y| x - y }
    end

    def inches(point)
      point.map { |value| value.to_f / 25.4 }
    end

    def centroid(ring)
      ring.transpose.map { |axis| axis.sum.to_f / axis.length }
    end

    # The incoming mesh has a closed eight-vertex prism for every clipped
    # downslope section. Reuse all of a first station's faces and CAD tags.
    def copy_programs(spec, mesh)
      input = mesh.fetch('vertices')
      source_faces = mesh.fetch('faces')
      consumed = 0
      programs = spec.fetch('runs').map do |run|
        count = run.fetch('count')
        raise 'Invalid straight rafter count' unless count.between?(2, 10_000)
        sections = run.fetch('sections')
        stride = sections * 8
        offset = run.fetch('segment_start') * 8
        raise 'Discontinuous rafter source' unless sections.positive? && consumed == offset
        first, last = run.fetch('path')
        delta = subtract(last, first)
        prototype = input.slice(offset, stride).map { |v| subtract(v, first) }
        expected = input.slice(offset, count * stride).map { |v| subtract(v, first) }
        expected.each_with_index do |point, index|
          station, vertex = index.divmod(stride)
          along = station.to_f / (count - 1)
          computed = prototype[vertex].zip(delta).map { |v, step| v + along * step }
          raise 'Nonuniform rafter cannot use Copy Along' unless subtract(point, computed).all? { |v| v.abs < 1e-5 }
        end
        first_face, face_count = run.fetch('segment_start') * 12, sections * 12
        faces = source_faces.slice(first_face, face_count).map { |indices| indices.map { |i| i-offset } }
        raise 'Rafter prototype has unexpected connectivity' unless faces.flatten.all? { |v| v.between?(0,stride-1) }
        count.times do |station|
          stored = source_faces.slice(first_face + station * face_count, face_count)
          same = stored.each_with_index.all? do |indices,i|
            indices.map { |v| v - offset - station * stride } == faces[i]
          end
          raise 'Nonuniform rafter faces cannot use Copy Along' unless same
        end
        consumed += count * stride
        template = mesh.slice('smooth','construction').merge('vertices'=>prototype, 'faces'=>faces)
        template['cad_faces'] = mesh.fetch('cad_faces').slice(first_face,face_count) if mesh['cad_faces']
        {type:'copy_along', name:run.fetch('id'), origin:first, delta:delta, count:count, template:template, expected:expected}
      end
      raise 'Uncovered custom roof geometry' unless consumed == input.length && source_faces.length == consumed / 8 * 12
      programs
    end

    def sweep_program(mesh)
      source = mesh.fetch('vertices')
      raise 'Straight ridge requires two rectangular rings' unless source.length == 8 && mesh.fetch('faces').length == 12
      origin = centroid(source.first(4))
      ring = source.first(4).map { |v| subtract(v, origin) }
      delta = subtract(source.fetch(4), source.first)
      raise 'Tapered or curved ridge cannot use Follow Me' unless source.first(4).zip(source.last(4)).all? { |a,b|
        subtract(subtract(b,a),delta).all? { |v| v.abs < 1e-5 }
      }
      area=mesh.fetch('faces').sum do |indices|
        a,b,c=indices.map { |index| source.fetch(index) }
        u,v=subtract(b,a),subtract(c,a)
        cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]
        Math.sqrt(cross.sum { |n| n*n })/2
      end
      {type:'follow_me', name:'ridge', origin:origin, delta:delta, profile:ring,
        expected:source.map { |v| subtract(v, origin) }, expected_area_mm2:area}
    end

    YF_TILE_BATCH_ROLES = %w[pan_tile_surface cover_tile_surface pan_tile_course cover_tile_course].freeze
    YF_SWEEP_ROLES = %w[ridge_course ridge_white_mortar].freeze

    # A tile batch has at most eight individually tessellated flutes or laps.
    # Its original component and occurrence remain the unit of local editing.
    def yf_tile_array(mesh)
      vertices = mesh.fetch('vertices')
      faces = mesh.fetch('faces')
      labels = mesh.fetch('cad_faces')
      return unless labels.size == faces.size
      (2..8).reverse_each do |count|
        next unless (vertices.size % count).zero? && (faces.size % count).zero?
        stride = vertices.size / count
        face_count = faces.size / count
        first_faces = faces.first(face_count)
        next unless stride >= 3 && face_count.positive?
        next unless first_faces.flatten.uniq.sort == (0...stride).to_a
        step = subtract(vertices.fetch(stride), vertices.first)
        next if step.all? { |value| value.abs < 1e-5 }
        repeating = (1...count).all? do |station|
          offset = stride * station
          vertices.first(stride).each_with_index.all? do |v,j|
            actual = vertices.fetch(offset + j)
            v.each_index.all? { |i| (actual[i] - v[i] - step[i] * station).abs < 1e-5 }
          end && first_faces.each_with_index.all? do |f,j|
            ix = station * face_count + j
            labels[ix] == labels[j] && faces[ix] == f.map { |v| v + offset }
          end
        end
        next unless repeating
        origin = vertices.first
        expected = vertices.map { |v| subtract(v, origin) }
        template = mesh.slice('smooth', 'construction').merge('vertices'=>expected.first(stride),
          'faces'=>first_faces, 'cad_faces'=>labels.first(face_count))
        return {type:'copy_along', name:'tile row', count:count, origin:origin,
          delta:step.map { |value| value * (count - 1) }, template:template, expected:expected}
      end
      nil
    end

    def yf_roof_program(leaf)
      shape = leaf.fetch('shape')
      return unless shape['primitive'] == 'mesh'
      mesh = shape.fetch('parameters')
      return yf_tile_array(mesh) if YF_TILE_BATCH_ROLES.include?(leaf['role'])
      return unless YF_SWEEP_ROLES.include?(leaf['role'])
      vertices = mesh.fetch('vertices')
      return unless vertices.size == 8 && mesh.fetch('faces').size == 12
      axis = subtract(vertices[4], vertices[0])
      return unless vertices.first(4).each_with_index.all? do |v,i|
        subtract(subtract(vertices[4+i], v), axis).all? { |n| n.abs < 1e-5 }
      end
      # Follow Me extrudes normal to its initial face. Keep a sheared or
      # tapered segment in the rule geometry unless local axes are orthogonal.
      return unless [1,3].all? do |i|
        side = subtract(vertices[i], vertices[0])
        side.zip(axis).sum { |a,b| a*b }.abs < 1e-8 * Math.sqrt(side.sum { |a| a*a } * axis.sum { |a| a*a })
      end
      sweep_program(mesh)
    end

    def install_yf_roof_program(member, leaf, material_map)
      program = yf_roof_program(leaf)
      return unless program
      groups = member.entities.grep(Sketchup::Group)
      raise 'YF linear roof requires its one generated mesh group' unless groups.one? && member.entities.length == 1
      group = groups.first
      group.make_unique if group.definition.instances.length > 1
      original = group.entities.to_a
      raise 'YF mesh group contains non-mesh geometry' unless original.any? { |e| e.is_a?(Sketchup::Face) } &&
        original.all? { |e| e.is_a?(Sketchup::Face) || e.is_a?(Sketchup::Edge) }
      material = material_map.fetch(leaf.fetch('material'),leaf.fetch('material'))
      AlmaSketchupMCP.with_timber_output_model(member.model) do
        add_program(group.entities, member.model, leaf.fetch('name'), program, material)
      end
      group.entities.erase_entities(original)
      member.set_attribute(DICT, 'has_rules', true)
      group.definition.set_attribute(DICT, 'container', true)
    end

    # Native inches and solver millimetres can land on opposite sides of a
    # rounded grid boundary. Confirm actual distances in neighbouring cells.
    def first_unmatched(points, reference, tolerance=0.001)
      bins=reference.group_by { |point| point.map { |v| (v/tolerance).floor } }
      points.find do |point|
        key=point.map { |v| (v/tolerance).floor }
        offsets=[0,-1,1]
        !offsets.any? do |x|
          offsets.any? do |y|
            offsets.any? do |z|
              (bins[[key[0]+x,key[1]+y,key[2]+z]] || []).any? do |candidate|
                subtract(candidate,point).sum { |v| v*v } <= tolerance*tolerance
              end
            end
          end
        end
      end
    end

    def collect_output(entities, transform, points, measure_area:)
      area=0.0
      entities.each do |entity|
        if entity.is_a?(Sketchup::Face)
          area+=entity.area(transform)*25.4**2 if measure_area
          entity.vertices.each do |vertex|
            mm = vertex.position.transform(transform).to_a.map { |coordinate| coordinate.to_f * 25.4 }
            points[mm] = true
          end
        elsif entity.respond_to?(:definition)
          area+=collect_output(entity.definition.entities, transform * entity.transformation, points, measure_area:measure_area)
        end
      end
      area
    end

    def geometry_matches!(definition, program)
      if program[:type]=='copy_along' && definition.entities.grep(Sketchup::ComponentInstance).length != program.fetch(:count)
        raise 'Native rafter count differs from the fixed roof rule'
      end
      actual = {}
      area=collect_output(definition.entities, Geom::Transformation.new, actual, measure_area:program.key?(:expected_area_mm2))
      if program.key?(:expected_area_mm2) && (area-program[:expected_area_mm2]).abs > [1,program[:expected_area_mm2]*1e-6].max
        raise 'Native ridge sweep did not retain both caps and all side surfaces'
      end
      points=actual.keys
      expected=program.fetch(:expected).uniq
      added=first_unmatched(points,expected)
      missing=first_unmatched(expected,points)
      if points.empty? || added || missing
        raise "Native #{program[:name]} differs from the roof rule: unexpected #{added.inspect}, missing #{missing.inspect} mm"
      end
    end

    def add_program(entities, model, member, program, material)
      type = program.fetch(:type)
      name = "#{member} / #{program.fetch(:name)}"
      definition = model.definitions.add(name)
      # A separate edge-only path prevents the sweep profile and its path from
      # splitting each other before the native procedure receives them.
      path = model.definitions.add("#{name} path")
      path.entities.add_line([0,0,0], inches(program.fetch(:delta)))
      definition.entities.add_instance(path, Geom::Transformation.new)
      if type=='copy_along'
        section = model.definitions.add("#{name} template")
        AlmaSketchupMCP.add_mesh(section.entities, program.fetch(:template).merge('name'=>"#{name} section",'material'=>material))
        definition.entities.add_instance(section, Geom::Transformation.new)
        parameters = {'placement_mode'=>'entire_curve', 'distribution'=>'count', 'count'=>program.fetch(:count), 'orientation'=>'none'}
        AlmaSketchupMCP.native_procedure_copy_output_estimate(definition, parameters, attaching:true)
        procedure = Sketchup::PROCEDURE_ID_COPY_ALONG
      else
        face = definition.entities.add_face(program.fetch(:profile).map { |v| inches(v) })
        raise 'Invalid straight ridge sweep profile' unless face
        face.material = face.back_material = model.materials[material] if material
        procedure = Sketchup::PROCEDURE_ID_FOLLOW_ME
        parameters = {}
      end
      definition.attach_procedure(procedure, parameters)
      raise "Native #{type} rejected its controls" unless definition.procedural?
      definition.run_procedures(:force) if definition.entities.length.zero?
      geometry_matches!(definition, program)
      definition.set_attribute('AlmaSketchupMCP', 'native_procedure_type', type)
      definition.set_attribute(DICT, 'control_digest', control_digest(definition))
      instance = entities.add_instance(definition, Geom::Transformation.translation(inches(program.fetch(:origin))))
      instance.name = program.fetch(:name)
      instance.material = model.materials[material] if material
    end

    def control_digest(definition)
      [AlmaSketchupMCP.native_procedure_control_digest(definition), definition.get_procedure_parameters.transform_keys(&:to_s).sort].to_json
    end

    def modified?(member)
      return false unless member && member.get_attribute(DICT, 'has_rules')
      visited = {}
      pending = [member]
      until pending.empty?
        definition = pending.pop
        next if visited[definition]
        visited[definition] = true
        baseline = definition.get_attribute(DICT, 'control_digest')
        return true if baseline && (!definition.procedural? || baseline != control_digest(definition))
        next if baseline
        definition.entities.each do |entity|
          next unless entity.respond_to?(:definition)
          nested = entity.definition
          pending << nested if nested.get_attribute(DICT, 'container') || nested.get_attribute(DICT, 'control_digest')
        end
      end
      false
    end

    def definitions(model, recipe, declarations, material_map)
      return {} if declarations.empty?
      parts = recipe.fetch('parts').to_h { |row| [row.fetch('id'), row] }
      declarations.to_h do |id, spec|
        leaf = parts.fetch(spec.fetch('geometry_id'))
        mesh = leaf.fetch('shape').fetch('parameters')
        material = material_map.fetch(leaf.fetch('material'),leaf.fetch('material'))
        wrapper = model.definitions.add(id)
        wrapper.set_attribute(DICT, 'container', true)
        geometry = wrapper.entities.add_group
        geometry.definition.set_attribute(DICT, 'container', true)
        geometry.name = leaf.fetch('name')
        AlmaSketchupMCP.annotate_group(geometry, {'id'=>leaf.fetch('id'),'qa'=>leaf.fetch('qa',{}).merge('part_id'=>leaf.fetch('id'),'role'=>leaf.fetch('role'))}, 'mesh')
        programs = spec.fetch('type')=='copy_along' ? copy_programs(spec,mesh) : [sweep_program(mesh)]
        programs.each { |program| add_program(geometry.entities,model,id,program,material) }
        [id, wrapper]
      end
    end

    # Only the normal creation entry supplies a fresh seed. Copy its direct
    # occurrences, leave the source mesh untouched, and rebind just the addressed
    # member. All connection anchors, names and instance finish remain in place.
    def fresh_seed(original, replacements)
      return original if replacements.empty?
      seed = original.model.definitions.add("#{original.name} linear controls")
      seed.entities.add_copy(original.entities.to_a, transform:Geom::Transformation.new)
      replacements.each do |id, definition|
        matches = seed.entities.grep(Sketchup::ComponentInstance).select { |instance| instance.name == id }
        raise "Missing or ambiguous straight timber member #{id}" unless matches.one?
        matches.first.definition = definition
      end
      seed
    end
  end
end
