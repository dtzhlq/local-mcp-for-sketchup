# frozen_string_literal: true
require_relative '../../sketchup_plugin/alma_sketchup_mcp/yf_dian_procedures'

# Use the native callback's occurrence replacement on two windows, one beam
# and one bracket, preserving shapes and placements from the rule worker.
graph = AlmaSketchupMCP::YfDianGraph
reports = JSON.parse(STDIN.read).map do |stage|
  engine = AlmaSketchupMCP::YfDianProcedures
  original,edited,parameters = stage.values_at('original','edited','parameters')
  engine.define_singleton_method(:compile) do |_source,design,by_member|
    raise 'Unexpected variant request' unless design==parameters && by_member.size==1 &&
      by_member.all? { |key,value| stage.fetch('dimensions').fetch(key)==value }
    edited
  end
  rows = stage.fetch('rows')
  direct,descendants = stage.fetch('structural') ? [[],engine.override_tree(rows)] : [rows,[]]
  recipe = engine.apply_edits({},original,[],parameters,direct,descendants)
  parts = graph.index(recipe)
  id = recipe.fetch('root_id')
  frame, = graph.resolve(parts,id,[id+'-frame'])
  beam = frame.fetch('assembly').fetch('children').find { |e| graph.occurrence(e).include?('-mingfu-') }
  shape, = graph.resolve(parts,frame.fetch('id'),[graph.occurrence(beam)])
  leaf = parts.fetch(shape.fetch('assembly').fetch('children').first.fetch('part_id'))
  section = [1,2].map do |axis|
    lo,hi=leaf.fetch('shape').fetch('parameters').fetch('vertices').map { |v| v[axis] }.minmax
    (hi-lo).round(4)
  end
  enclosure, = graph.resolve(parts,id,[id+'-enclosure'])
  bars = enclosure.fetch('assembly').fetch('children').to_h do |opening|
    window = parts.fetch(opening.fetch('part_id'))
    mullions = window.fetch('assembly').fetch('children').select { |child| graph.occurrence(child).match?(/-mullion-\d+\z/) }
    raise 'Coincident mullions' unless mullions.map { |m| m.fetch('origin')[0] }.each_cons(2).all? { |a,b| a<b }
    mullions.each do |m|
      piece = parts.fetch(m.fetch('part_id'))
      geometry = parts.fetch(piece.fetch('assembly').fetch('children').first.fetch('part_id'))
      z = geometry.fetch('shape').fetch('parameters').fetch('vertices').map(&:last).minmax
      raise 'A mullion lost its vertical geometry' unless z.last-z.first>1000
    end
    [graph.occurrence(opening),mullions.size]
  end
  foot_width = lambda do |source|
    idx=graph.index(source)
    bracket, = graph.resolve(idx,id,[id+'-frame',id+'-main-column-1-1-bracket'])
    ludou=bracket.fetch('assembly').fetch('children').find { |e| graph.occurrence(e).end_with?('-ludou') }
    seat=idx.fetch(ludou.fetch('part_id'))
    body=seat.fetch('assembly').fetch('children').find { |e| graph.occurrence(e).end_with?('-body') }
    geometry=idx.fetch(idx.fetch(body.fetch('part_id')).fetch('assembly').fetch('children').first.fetch('part_id'))
    vertices=geometry.fetch('shape').fetch('parameters').fetch('vertices')
    floor=vertices.map(&:last).min
    lo,hi=vertices.select { |v| (v.last-floor).abs<0.01 }.map(&:first).minmax
    hi-lo
  end
  {stage:stage.fetch('name'),windows:bars,beam_mm:section,bracket_foot_mm:foot_width.call(recipe),default_bracket_foot_mm:foot_width.call(original)}
end
puts JSON.generate(reports)
