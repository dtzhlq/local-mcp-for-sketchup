# frozen_string_literal: true
require 'json'
require 'fileutils'

# Load only from the dedicated QA startup after AlmaSketchupMCP.start. This
# observer reads real geometry. The window UI probe sets the active editing
# context and invokes the product dialog. Only the UI operator enters a value.
module AlmaYfNativeQA
  extend self
  FAMILY = 'native_procedure_type'
  PREFIX = 'alma.timber.yf_dian.'
  def field(definition, key)
    definition.get_attribute('AlmaSketchupMCP',key)
  end
  def match(entities, name)
    found=entities.grep(Sketchup::ComponentInstance).select { |i| i.name==name }
    raise "Expected one occurrence #{name}; found #{found.size}" unless found.size==1
    found.first
  end
  def vertex_points(entities, transform, points)
    entities.grep(Sketchup::Face).each do |face|
      face.vertices.each { |v| points << v.position.transform(transform).to_a.map { |c| c.to_f*25.4 } }
    end
    entities.each do |entity|
      next unless entity.is_a?(Sketchup::Group) || entity.is_a?(Sketchup::ComponentInstance)
      vertex_points(entity.definition.entities,transform*entity.transformation,points)
    end
  end
  def shaft(column, parent, name)
    part=match(column.definition.entities,name+'-shaft')
    points=[]
    vertex_points(part.definition.entities,parent*column.transformation*part.transformation,points)
    raise 'Column shaft has no native faces' if points.empty?
    lo, hi=points.map(&:last).minmax
    bottom=points.select { |p| (p[2]-lo).abs<0.02 }
    top=points.select { |p| (p[2]-hi).abs<0.02 }
    ring=->(set,axis){set.map { |p| p[axis] }.minmax}
    xmin,xmax=ring.call(bottom,0)
    { min_z_mm:lo,max_z_mm:hi,diameter_mm:xmax-xmin,
      top_center_mm:[ring.call(top,0).sum/2.0,ring.call(top,1).sum/2.0,hi] }
  end
  def bearing_bottom(bracket, frame)
    seats = bracket.definition.entities.grep(Sketchup::ComponentInstance).select { |i| i.name.end_with?('-ludou') }
    raise 'Expected one actual ludou seat in the bracket' unless seats.one?
    seat = seats.first
    body = match(seat.definition.entities, seat.name + '-body')
    transform = frame * bracket.transformation * seat.transformation * body.transformation
    faces = []
    collect = lambda do |entities, world|
      entities.grep(Sketchup::Face).each do |face|
        vertices = face.respond_to?(:outer_loop) ? face.outer_loop.vertices : face.vertices
        faces << vertices.map { |v| v.position.transform(world).to_a.map { |c| c.to_f * 25.4 } }
      end
      entities.each do |child|
        next unless child.is_a?(Sketchup::Group) || child.is_a?(Sketchup::ComponentInstance)
        collect.call(child.definition.entities, world * child.transformation)
      end
    end
    collect.call(body.definition.entities, transform)
    raise 'Ludou body has no native faces' if faces.empty?
    z = faces.map { |vertices| vertices.map(&:last).min }.min
    bottom = faces.select { |vertices| vertices.all? { |v| (v[2]-z).abs < 0.02 } }
    raise 'Ludou has no horizontal bottom face' if bottom.empty?
    footprint = bottom.flatten(1)
    center = [0,1].map { |axis| footprint.map { |v| v[axis] }.minmax.sum / 2.0 } + [z]
    # The source's base has no holes and may be triangulated or a single face.
    area = bottom.sum do |vertices|
      closed = vertices + [vertices.first]
      closed.each_cons(2).sum { |a,b| a[0] * b[1] - a[1] * b[0] }.abs / 2.0
    end
    raise 'Ludou bottom face has zero area' unless area.positive?
    {center_mm:center, horizontal_faces:bottom.size, footprint_area_mm2:area}
  end

  def detail_member(root)
    definition=root.definition
    {pid:root.persistent_id.to_s,family:field(definition,FAMILY),procedural:definition.procedural?,
      parameters:definition.get_procedure_parameters.transform_keys(&:to_s)}
  end

  def detail_points(member, instance)
    points=[]
    vertex_points(instance.definition.entities,member.transformation*instance.transformation,points)
    raise "No native faces in #{instance.name}" if points.empty?
    points
  end

  def physical_bars(window)
    window.definition.entities.grep(Sketchup::ComponentInstance).map do |inst|
      next unless inst.name.match?(/-mullion-\d+\z/)
      points=detail_points(window,inst)
      x=points.map(&:first).minmax
      low,high=points.map(&:last).minmax
      {id:inst.persistent_id.to_s,center_x_mm:x.sum/2.0,height_mm:high-low}
    end.compact.sort_by { |bar| bar[:center_x_mm] }
  end

  def window_and_ridge(roots)
    raise 'Expected two original members' unless roots.size == 2
    window=roots.find { |r| field(r.definition,FAMILY)==PREFIX+'member.lattice_window' }
    ridge=roots.find { |r| field(r.definition,FAMILY)==PREFIX+'member.tiled_ridge' }
    raise 'Missing native window or ridge' unless window && ridge
    bars=physical_bars(window)
    # Segment 1 crosses the very same west bay as front-opening-1. Its roof
    # line slopes, so compare bottom vertices of successive courses at one end.
    courses=ridge.definition.entities.grep(Sketchup::ComponentInstance).each_with_object({}) do |inst,out|
      match=/-main-ridge-course-(\d+)-1-0\z/.match(inst.name)
      next unless match
      level=Integer(match[1])
      raise 'Duplicate west ridge course' if out.key?(level)
      pts=detail_points(ridge,inst)
      ys=pts.map { |p| p[1] }.minmax
      xmin=pts.map(&:first).min
      z=pts.select { |point| (point.first-xmin).abs<0.02 }.map(&:last).min
      out[level]={width_mm:ys.last-ys.first,lower_west_z_mm:z,west_x_mm:xmin}
    end
    raise 'West main ridge courses incomplete' unless courses.size>=4 && courses.keys.sort==(0...courses.size).to_a
    raise 'Measured ridge courses use different endpoints' if (courses[1][:west_x_mm]-courses[2][:west_x_mm]).abs>0.02
    {window:detail_member(window).merge(bars:bars),
     ridge:detail_member(ridge).merge(courses:courses,foot_width_mm:courses[0][:width_mm],
       top_width_mm:courses[courses.size-1][:width_mm],
       body_width_mm:2*courses[1][:width_mm]-courses[2][:width_mm],
       course_pitch_mm:courses[2][:lower_west_z_mm]-courses[1][:lower_west_z_mm])}
  end

  def output_face_count(entities)
    entities.sum do |entity|
      if entity.is_a?(Sketchup::Face)
        1
      elsif entity.is_a?(Sketchup::ComponentInstance) || entity.is_a?(Sketchup::Group)
        output_face_count(entity.definition.entities)
      else
        0
      end
    end
  end

  def linear_roof_programs(entities)
    pending = entities.grep(Sketchup::ComponentInstance).map(&:definition)
    seen = {}
    programs = {}
    until pending.empty?
      definition = pending.pop
      next if seen[definition.persistent_id]
      seen[definition.persistent_id] = true
      type = field(definition, FAMILY)
      if %w[copy_along follow_me].include?(type)
        raise 'Registered roof program has no output' unless definition.procedural? && !definition.entities.to_a.empty?
        native = definition.get_procedure_parameters.transform_keys(&:to_s)
        # Follow Me may put its resulting faces in a nested group.
        output = type == 'copy_along' ? definition.entities.grep(Sketchup::ComponentInstance).length : output_face_count(definition.entities)
        programs[definition.persistent_id.to_s] = {type:type, count:native['count'], output:output}
        next
      end
      definition.entities.each { |entity| pending << entity.definition if entity.respond_to?(:definition) }
    end
    programs.values
  end

  def roof_slope_counts(roof, world, id, kind)
    slope = match(roof.definition.entities, "#{id}-#{kind}-roof-north")
    prefix = "#{id}-#{kind}-roof-north"
    members = slope.definition.entities.grep(Sketchup::ComponentInstance)
    disks = members.select { |e| e.name.start_with?(prefix+'-tile-end-') }
    # Tile-end origins lie on the centerlines of the fired cover tiles. At the
    # center of the north eave their horizontal spacing is the nominal pitch.
    xs = disks.map { |e| (world * slope.transformation * e.transformation).origin.x.to_f * 25.4 }.sort
    center = xs.each_cons(2).min_by { |a,b| (a+b).abs }
    raise 'Missing north eave tile ends' unless center
    block = match(roof.definition.entities, "#{id}-#{kind}-shengtou-1-1")
    pts = []
    vertex_points(block.definition.entities, world * block.transformation, pts)
    raise 'Corner tip has no measurable faces' if pts.empty?
    { rafter_segments:members.count { |e| e.name.start_with?(prefix+'-rafter-') },
      tile_ends:xs.size, tile_pitch_mm:center.last-center.first, corner_top_mm:pts.map(&:last).max }
  end

  def inspect_request(req, doc)
    roots=doc.entities.grep(Sketchup::ComponentInstance)
    roots=roots.select { |e| field(e.definition,FAMILY).to_s.start_with?(PREFIX) }
    base={ pid:Process.pid,version:Sketchup.version,source_path:doc.path,
      root_entities:doc.entities.size,native_yf_roots:roots.map { |i| {pid:i.persistent_id.to_s,name:i.name,type:field(i.definition,FAMILY)} } }
    return base if req.fetch('probe')=='status'
    return base.merge(window_and_ridge(roots)) if req['probe']=='details'
    raise "Expected one YF root, found #{roots.size}" unless roots.one?
    root=roots.first
    definition=root.definition
    base[:root_pid]=root.persistent_id.to_s
    base[:root_family]=field(definition,FAMILY)
    base[:parameters]=definition.get_procedure_parameters.transform_keys(&:to_s)
    if req['probe']=='hall-window-open'
      raise 'Use the QA root only' unless req['fixture']==doc.path && field(definition,FAMILY)==PREFIX+'hall'
      id='qa-yf-hall'
      enclosure=match(definition.entities,id+'-enclosure')
      west=match(enclosure.definition.entities,id+'-front-opening-0')
      east=match(enclosure.definition.entities,id+'-front-opening-4')
      raise 'Two lattice windows required' unless [west,east].all? { |item| field(item.definition,FAMILY)==PREFIX+'member.lattice_window' }
      before=[west,east].map { |item| physical_bars(item).length }
      raise "Unexpected window baseline #{before.inspect}" unless before==[25,25]
      selected_name=west.name
      file=File.join(@dir,'window-panel-outcome.json')
      raise 'Prior panel interaction exists' if File.exist?(file)
      base[:west_east_before]=before
      base[:operator]='native UI.inputbox; product single-occurrence editor'
      UI.start_timer(0.2,false) do
        begin
          raise 'QA document changed' unless Sketchup.active_model==doc && doc.path==req['fixture']
          raise 'Another edit context is active' if doc.active_path
          # SketchUp opens the procedure's inputs for editing. Follow the
          # actual controls a user can select in the nested editing context.
          doc.active_path=[root]
          control_enclosure=match(doc.active_entities,id+'-enclosure')
          doc.active_path=[root,control_enclosure]
          control_west=match(doc.active_entities,selected_name)
          doc.selection.clear
          doc.selection.add(control_west)
          scope=AlmaSketchupMCP::YfDianProcedures
          raise 'Cannot enter the west window editing context' unless scope.selected_member(doc)==control_west
          # The same entry point registered by the product context menu shows
          # the native modal; no parameter value is supplied by this probe.
          scope.edit_selected_member(doc,control_west)
          result={pid:Process.pid,source_path:doc.path,selected:selected_name,dialog_returned:true}
        rescue StandardError=>error
          result={pid:Process.pid,error:error.full_message}
        ensure
          doc.active_path=nil if doc==Sketchup.active_model && doc.active_path
        end
        File.write(file,JSON.generate(result))
      end
      return base
    end
    if req['probe']=='hall-roof'
      id = 'qa-yf-hall'
      roof = match(definition.entities, id+'-main-roof')
      frame = match(definition.entities, id+'-subsidiary-roof-frame')
      sub = match(frame.definition.entities, id+'-subsidiary-roof')
      base[:tile_arrays] = linear_roof_programs(roof.definition.entities).select { |program| program[:type] == 'copy_along' }
      ridges = match(definition.entities, id+'-ridges')
      base[:ridge_sweeps] = linear_roof_programs(ridges.definition.entities).select { |program| program[:type] == 'follow_me' }
      base[:main] = roof_slope_counts(roof, root.transformation * roof.transformation, id, 'main')
      base[:subsidiary] = roof_slope_counts(sub, root.transformation * frame.transformation * sub.transformation, id, 'subsidiary')
      return base
    end
    if req['probe']=='hall-bays'
      id='qa-yf-hall'
      enclosure=match(definition.entities,id+'-enclosure')
      framework=match(definition.entities,id+'-frame')
      frame=root.transformation*framework.transformation
      base[:openings]=enclosure.definition.entities.grep(Sketchup::ComponentInstance).filter_map do |i|
        next unless i.name.start_with?(id+'-front-opening-')
        bars=physical_bars(i)
        raise 'Missing or coincident physical lattice bars' unless bars.all? { |b| b[:height_mm]>1000 } && bars.each_cons(2).all? { |a,b| a[:center_x_mm]<b[:center_x_mm] }
        {key:i.name,center_x_mm:(root.transformation*enclosure.transformation*i.transformation).origin.x.to_f*25.4,
         definition_pid:i.definition.persistent_id.to_s,bars:bars.length,bar_centers_mm:bars.map { |b| b[:center_x_mm] },family:field(i.definition,FAMILY)}
      end.sort_by { |i| i[:center_x_mm] }
      base[:support_gaps_mm]=[2,3].map do |index|
        name="#{id}-main-column-#{index}-1"
        column=match(framework.definition.entities,name)
        bracket=match(framework.definition.entities,name+'-bracket')
        top=shaft(column,frame,name)[:top_center_mm]
        bottom=bearing_bottom(bracket,frame)[:center_mm]
        Math.sqrt(bottom.zip(top).sum { |a,b| (a-b)**2 })
      end
      return base
    end
    if req['probe']=='column'
      raise 'Wrong column family' unless base[:root_family]==PREFIX+'member.column'
      base[:shaft]=shaft(root,Geom::Transformation.new,'yf-qa-main-column-0--1')
    elsif %w[hall hall-edits].include?(req['probe'])
      raise 'Wrong hall family' unless base[:root_family]==PREFIX+'hall'
      id='qa-yf-hall'
      if req['probe']=='hall'
        seen={}
        by_family=Hash.new(0)
        pending=[definition]
        until pending.empty?
          current=pending.pop
          next if seen[current]
          seen[current]=true
          family=field(current,FAMILY)
          next unless current.procedural? && family.to_s.start_with?(PREFIX)
          by_family[family]+=1
          current.entities.grep(Sketchup::ComponentInstance).each { |item| pending << item.definition }
        end
        base[:physical_definition_counts]=by_family
      end
      base[:assemblies]=definition.entities.grep(Sketchup::ComponentInstance).map do |part|
        d=part.definition
        {name:part.name,pid:part.persistent_id.to_s,definition_pid:d.persistent_id.to_s,family:field(d,FAMILY),procedural:d.procedural?}
      end
      framework=match(definition.entities,id+'-frame')
      frame=root.transformation*framework.transformation
      if req['probe']=='hall-edits'
        enclosure=match(definition.entities,id+'-enclosure')
        ridges=match(definition.entities,id+'-ridges')
        base[:window_family]=field(match(enclosure.definition.entities,id+'-front-opening-1').definition,FAMILY)
        base[:ridge_family]=field(match(ridges.definition.entities,id+'-main-ridge').definition,FAMILY)
        base[:member_checks]=[1,2].map do |index|
          beam=match(framework.definition.entities,"#{id}-mingfu-#{index}-long-placed")
          bracket=match(framework.definition.entities,"#{id}-main-column-#{index}-1-bracket")
          vertices=[]
          vertex_points(beam.definition.entities,Geom::Transformation.new,vertices)
          raise 'Expected physical faces for the measured beam' if vertices.empty?
          width=vertices.map { |v| v[1] }.minmax
          height=vertices.map { |v| v[2] }.minmax
          {beam:detail_member(beam),bracket:detail_member(bracket),beam_width_mm:width.last-width.first,
            beam_height_mm:height.last-height.first,bracket_base_area_mm2:bearing_bottom(bracket,frame)[:footprint_area_mm2]}
        end
        # Feet use the true column grid; shaft heads are inclined inwards.
        base[:bay_between_shafts_mm]=[2,3].map do |index|
          name="#{id}-main-column-#{index}-1"
          column=match(framework.definition.entities,name)
          shaft_part=match(column.definition.entities,name+'-shaft')
          vertices=[]
          vertex_points(shaft_part.definition.entities,frame*column.transformation*shaft_part.transformation,vertices)
          z=vertices.map(&:last).min
          ends=vertices.select { |v| (v.last-z).abs<0.02 }.map(&:first).minmax
          ends.sum/2.0
        end.reduce { |left,right| right-left }
      end
      base[:supports]=[[0,-1],[2,1],[5,1]].map do |index,side|
        key="#{id}-main-column-#{index}-#{side}"
        column=match(framework.definition.entities,key)
        bracket=match(framework.definition.entities,key+'-bracket')
        measured=shaft(column,frame,key)
        seat=(frame*bracket.transformation).origin.to_a.map { |c| c.to_f*25.4 }
        bottom=bearing_bottom(bracket,frame)
        difference=Math.sqrt(bottom[:center_mm].zip(measured[:top_center_mm]).sum { |a,b| (a-b)**2 })
        {column:key,column_family:field(column.definition,FAMILY),bracket_family:field(bracket.definition,FAMILY),
          column_top_mm:measured[:top_center_mm],bracket_seat_mm:seat,ludou_bottom:bottom,gap_mm:difference}
      end
    else
      raise 'Unknown QA measurement'
    end
    base
  end
  def tick
    request=File.join(@dir,'request.json')
    return unless File.file?(request)
    req=JSON.parse(File.binread(request,4096))
    token=req.fetch('token')
    return unless token.match?(/\A[0-9a-f-]{36}\z/) && req['pid']==Process.pid
    response=File.join(@dir,'response-'+token+'.json')
    return if File.exist?(response)
    begin
      doc=Sketchup.active_model
      fixture=File.join(File.dirname(@dir),'fixture.skp')
      raise 'QA document changed' unless doc && doc.path==fixture && req['fixture']==fixture && Sketchup.version.to_i==27
      body=inspect_request(req,doc)
    rescue StandardError=>error
      body={error:error.message,pid:Process.pid}
    end
    File.binwrite(response+'.tmp',JSON.generate(body))
    File.rename(response+'.tmp',response)
  end
  def install
    return if @timer
    @dir=File.join(File.dirname(AlmaSketchupMCP::STATE_DIR),'yf-qa')
    FileUtils.mkdir_p(@dir)
    File.write(File.join(@dir,'observer.json'),JSON.generate({pid:Process.pid,source:__FILE__}))
    @timer=UI.start_timer(0.3,true) { tick }
  end
  install
end
