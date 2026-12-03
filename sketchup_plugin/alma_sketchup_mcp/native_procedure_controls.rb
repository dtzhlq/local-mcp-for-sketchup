# frozen_string_literal: true

module AlmaSketchupMCP
  # Four actual vertices enclose a tetrahedron in the convex hull of the copy.
  # Its inscribed diameter bounds projected width from below for every path
  # direction, including when copies are rotated around a bend.
  def minimum_copy_width_mm(instance)
    raise 'zero gap requires native geometry measurement' unless defined?(Geom::Transformation) && instance.transformation.is_a?(Geom::Transformation)
    points = []
    visit = lambda do |entities, transform, depth|
      raise 'source nesting too deep to measure zero gap' if depth > 24
      entities.each do |entity|
        break if points.length >= 2048
        if entity.is_a?(Sketchup::Edge)
          entity.vertices.each { |v| points << v.position.transform(transform) }
        elsif entity.respond_to?(:definition) && entity.respond_to?(:transformation)
          visit.call(entity.definition.entities, transform * entity.transformation, depth + 1)
        end
      end
    end
    visit.call(instance.definition.entities, instance.transformation, 0)
    raise 'zero gap requires a measurable source extent' if points.length < 4
    a = points.first
    b = points.max_by { |p| a.distance(p).to_f }
    ab = b - a
    c = points.max_by { |p| ab.cross(p - a).length.to_f }
    normal = ab.cross(c - a)
    d = points.max_by { |p| normal.dot(p - a).abs }
    triple = normal.dot(d - a).abs.to_f
    double_area = [[a,b,c], [a,b,d], [a,c,d], [b,c,d]].sum do |i,j,k|
      (j - i).cross(k - i).length.to_f
    end
    raise 'zero gap requires a nondegenerate source extent' unless double_area.positive? && triple.positive?
    2 * triple / double_area * MM_PER_INCH
  end

  # Replace just the requested Follow Me input roles. Untouched controls may
  # reference shared definitions (e.g. a path shared by glass and handrails).
  # Replacing a reference in this definition leaves its shared source intact.
  def replace_follow_me_controls(definition, changes)
    raise 'control edit needs path or profiles' unless changes.is_a?(Hash) && !changes.empty? && (changes.keys - %w[path profiles]).empty?
    point_list = lambda do |ring, min|
      raise 'invalid number of control points' unless ring.is_a?(Array) && ring.length.between?(min, 2048)
      ring.map do |p|
        raise 'invalid control point in mm' unless p.is_a?(Array) && p.length == 3 && p.all? { |x| x.is_a?(Numeric) && x.finite? }
        Geom::Point3d.new(*p.map { |x| x.to_f / MM_PER_INCH })
      end
    end
    path = point_list.call(changes['path'], 2) if changes.key?('path')
    if path && path.uniq { |p| p.to_a.map(&:to_f) }.length != path.length
      raise 'Follow Me requires an open path without repeated vertices'
    end
    if changes.key?('profiles')
      rings = changes['profiles']
      raise 'expected 1 to 64 profile polygons' unless rings.is_a?(Array) && rings.length.between?(1, 64)
      profiles = rings.map { |ring| point_list.call(ring, 3) }
    end
    controls = definition.control_entities
    paths, faces = [], []
    controls.each do |entity|
      if entity.is_a?(Sketchup::Edge)
        paths << entity if entity.faces.empty?
      elsif entity.is_a?(Sketchup::Face)
        faces << entity
      elsif entity.is_a?(Sketchup::ComponentInstance) && !entity.is_a?(Sketchup::Group)
        nested = entity.definition.entities.to_a
        if !nested.empty? && nested.all? { |child| child.is_a?(Sketchup::Edge) && child.faces.empty? }
          paths << entity
        elsif nested.grep(Sketchup::Face).length == 1
          faces << entity
        else
          raise 'ambiguous Follow Me control instance'
        end
      else
        raise 'unrecognized Follow Me control'
      end
    end
    removals = []
    removals.concat(paths) if path
    if profiles
      removals.concat(faces)
      removals.concat(faces.grep(Sketchup::Face).flat_map(&:edges))
    end
    controls.erase_entities(removals.uniq) unless removals.empty?
    if path
      created = controls.add_curve(path)
      raise 'SketchUp rejected the Follow Me path' unless created && created.length == path.length - 1
    end
    profiles&.each { |points| raise 'SketchUp rejected the Follow Me profile' unless controls.add_face(points) }
  end
end
