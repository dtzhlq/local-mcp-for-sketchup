# frozen_string_literal: true
require 'json'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/timber_linear_procedures'

# Expand the production descriptors in millimetres, independently of SketchUp,
# and compare to every canonical vertex across both slopes and the ridge.
linear=AlmaSketchupMCP::TimberLinearProcedures
JSON.parse(STDIN.read).each do |fixture|
  parts=fixture.fetch('parts').to_h { |part| [part.fetch('id'),part] }
  declarations=fixture.fetch('native_linear_members')
  raise 'missing two linear members' unless declarations.length==2
  declarations.each do |id,spec|
    leaf=parts.fetch(spec.fetch('geometry_id'))
    mesh=leaf.fetch('shape').fetch('parameters')
    raise 'joint and semantic leaf identity changed' unless parts.fetch(id).fetch('assembly').fetch('children')==[{'part_id'=>leaf.fetch('id')}]
    if spec.fetch('type')=='copy_along'
      programs=linear.copy_programs(spec,mesh)
      raise 'expected both slopes' unless programs.length==2
      points=programs.flat_map do |program|
        count=program.fetch(:count)
        section=program.fetch(:template)
        raise 'lost section faces' unless section.fetch('faces').size==section.fetch('cad_faces').size
        (0...count).flat_map do |station|
          section.fetch('vertices').map do |vertex|
            vertex.each_index.map { |i| program[:origin][i]+vertex[i]+station.to_f*program[:delta][i]/(count-1) }
          end
        end
      end
      custom=Marshal.load(Marshal.dump(mesh))
      custom['vertices'][-1][2]+=7
      begin
        linear.copy_programs(spec,custom)
        raise 'hand-shaped rafter incorrectly accepted'
      rescue RuntimeError => error
        raise unless error.message.include?('Nonuniform rafter')
      end
    else
      program=linear.sweep_program(mesh)
      points=[0,1].flat_map do |end_index|
        program[:profile].map { |v| v.each_index.map { |i| v[i]+program[:origin][i]+end_index*program[:delta][i] } }
      end
    end
    raise "#{id} differs from reference mesh" unless points.size==mesh.fetch('vertices').size &&
      points.zip(mesh.fetch('vertices')).all? { |a,b| linear.subtract(a,b).all? { |x| x.abs<1e-5 } } &&
      !linear.first_unmatched(mesh.fetch('vertices').uniq, points.uniq) && !linear.first_unmatched(points.uniq,mesh.fetch('vertices').uniq)
  end
end
puts 'Verified canonical ridge profiles, all rafter stations, faces, CAD tags and semantic anchors.'

raise 'spurious vertex accepted' unless linear.first_unmatched([[1.1,0,0]],[[1.1012,0,0]])
