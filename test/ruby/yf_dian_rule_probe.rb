# frozen_string_literal: true
require 'json'
require 'digest'

module Sketchup
  Face = Struct.new(:shape)
  class Procedure
    attr_reader :id
    def initialize(id:, description:, version:); @id=id; end
  end
  def self.register_procedure(p); (@registered ||= {})[p.id]=p; true; end
  def self.registered; @registered; end
  class ComponentInstance
    attr_reader :name, :definition
    def initialize(name, definition)
      @name, @definition=name, definition
      definition.instances << self
    end
  end
end
module Geom
  class Transformation; end
end
require_relative '../../sketchup_plugin/alma_sketchup_mcp/yf_dian_procedures'
Y = AlmaSketchupMCP::YfDianProcedures
G = AlmaSketchupMCP::YfDianGraph

class EntityList < Array
  alias clear! clear
  def add_copy(entities, transform:)
    raise unless transform.is_a?(Geom::Transformation)
    concat(entities.map { |item| item.is_a?(Sketchup::ComponentInstance) ? Sketchup::ComponentInstance.new(item.name, item.definition) : item })
  end
end
class NativeDefinition
  attr_accessor :entities, :control_entities
  attr_reader :instances, :name
  def initialize(name)
    @name, @entities, @instances, @attributes = name, EntityList.new, [], {}
  end
  def get_attribute(dict, key, default=nil); @attributes.fetch([dict,key],default); end
  def set_attribute(dict,key,value); @attributes[[dict,key]]=value; end
  def procedural?; !!@procedure; end
  def attach_procedure(id,p)
    @procedure=Sketchup.registered.fetch(id)
    @p=p
    @control_entities, @entities = @entities, EntityList.new
    validation=@procedure.validate(parameters:p)
    raise "invalid #{id} native fields: #{validation.inspect} #{p.inspect}" unless validation == true
    ran = @procedure.run(definition:self,parameters:p)
    raise "run failed: #{ran.inspect}" unless ran==true
  end
  def get_procedure_parameters; @p; end
end

dir=ARGV.fetch(0)
read=->(key){JSON.parse(File.read(File.join(dir,key+'.json')))}
base, other, contract, locally_edited = %w[baseline changed contract local].map(&read)
metadata = contract.fetch('metadata')
raise 'JS and Ruby registered different families' unless Sketchup.registered.keys.sort == contract.fetch('families').sort
contract.fetch('fields').each do |key, spec|
  actual=Y::FIELDS.fetch(key)
  %w[type default minimum maximum enum required].each { |field| raise "#{key}/#{field}" unless actual[field]==spec[field] }
end
raise 'section names differ' unless Y::SECTIONS==contract.fetch('sections')
parts=G.index(base)
root=base.fetch('root_id')
root_part=parts.fetch(root)
sections=root_part.fetch('assembly').fetch('children').map { |ref| parts.fetch(ref['part_id']).fetch('role') }
raise 'lost assembly' unless sections.sort==Y::SECTIONS.keys.sort

front_window = { 'path'=>[root+'-enclosure',root+'-front-opening-1'], 'parameters'=>{'bars'=>11} }
missing_window = { 'path'=>[root+'-enclosure',root+'-front-opening-removed'], 'parameters'=>{'bars'=>13} }
wrong_field = { 'path'=>[root+'-frame',root+'-main-column-0-1'], 'parameters'=>{'bars'=>12} }
preview = Y.override_preview(base, [], [front_window, missing_window, wrong_field])
raise 'discarded supported local override' unless preview['retained']==[front_window]
raise 'missing per-member conflict reasons' unless preview['conflicts'].map { |r| [r['path'],r['reason']] } ==
  [[missing_window['path'],'occurrence_removed_or_ambiguous'],[wrong_field['path'],'member_fields_changed']]
raise 'preview lost the local values' unless preview['conflicts'].first['parameters']=={'bars'=>13}
definitions={}
paths={}
build=lambda do |id,path|
  next definitions[id] if definitions.key?(id)
  part=parts.fetch(id)
  definition=NativeDefinition.new('namespace-'+id)
  definitions[id]=definition
  paths[part.fetch('role')] ||= path
  part.fetch('assembly').fetch('children').each do |edge|
    child=parts.fetch(edge.fetch('part_id'))
    name=G.occurrence(edge)
    if child['assembly']
      definition.entities << Sketchup::ComponentInstance.new(name,build.call(child['id'],path+[name]))
    else
      definition.entities << Sketchup::Face.new(child.fetch('shape'))
    end
  end
  definition
end
hall=build.call(root,[])
compiler=AlmaSketchupMCP::TimberRuleCompiler
compiler.define_singleton_method(:compile) do |input|
  next locally_edited unless input.fetch('yf_member_edits',{}).empty?
  next read.call('wider') if input.fetch('parameters')['middle_bay_chi']==28
  input.fetch('parameters')['chi_mm']==330 ? other : base
end
# An externally reused definition must be rejected before the first attach.
external=Sketchup::ComponentInstance.new('external',definitions.values.last)
begin
  Y.attach_hall!(hall,metadata,{})
  raise 'foreign definition accepted'
rescue ArgumentError,RuntimeError => e
  raise unless e.message.include?('outside')
end
raise 'partial attachment on ownership failure' if definitions.values.any?(&:procedural?)
external.definition.instances.delete(external)
Y.attach_hall!(hall,metadata,{})
require_relative 'yf_summary_cost_probe'
summary_cost = YfSummaryCostProbe.measure(definitions, hall)
definitions.each do |id,d|
  raise "not procedural: #{id}" unless d.procedural?
  binding = JSON.parse(d.get_attribute(Y::DICT,'source'))
  raise 'Member lost its authored renderer version' unless binding.fetch('rendering_version') == base.dig('provenance','rendering_version')
  expected=d.control_entities.map { |e| e.is_a?(Sketchup::ComponentInstance) ? [e.name,e.definition] : e }
  observed=d.entities.map { |e| e.is_a?(Sketchup::ComponentInstance) ? [e.name,e.definition] : e }
  raise "changed native default geometry #{id}" unless observed==expected
end

# Select by occurrence path, including an actual placement of a reusable tile.
# Compare native overlay input's complete tree recursively against the changed
# original rule, with semantic shape, material, order and every transform.
def signature(part,parts,memo)
  memo[part['id']] ||= Digest::SHA256.hexdigest(JSON.generate([part['role'],part['material'],part['shape'],
    part.dig('assembly','children')&.map { |edge| [edge['origin'],edge['transform'],signature(parts.fetch(edge['part_id']),parts,memo)] }]))
end
roles=%w[column mingfu column_bracket rafter pan_tile_surface tiled_ridge po_zi_ling_window chiwei_terminal]
other_parts=G.index(other)
original_hash, alternate_hash = {}, {}
linear = AlmaSketchupMCP::TimberLinearProcedures
roof_programs = base.fetch('parts').map do |leaf|
  next unless leaf['shape']
  program = linear.yf_roof_program(leaf)
  next unless program
  expected = leaf.fetch('shape').fetch('parameters').fetch('vertices')
  if program[:type] == 'copy_along'
    template = program.fetch(:template)
    generated = (0...program.fetch(:count)).flat_map do |i|
      template.fetch('vertices').map { |v| v.each_index.map { |j| program[:origin][j]+v[j]+program[:delta][j]*i/(program[:count]-1) } }
    end
    raise 'YF tile array changed published vertices' unless expected.size == generated.size &&
      generated.zip(expected).all? { |a,b| linear.subtract(a,b).all? { |n| n.abs < 1e-5 } }
    changed = Marshal.load(Marshal.dump(leaf.fetch('shape').fetch('parameters')))
    changed.fetch('vertices').last[2] += 3.0
    raise 'YF individually shaped surface incorrectly arrayed' if linear.yf_tile_array(changed)
  else
    raise 'Invalid constant-section sweep' unless program.fetch(:expected_area_mm2) > 0 && expected.size == 8
  end
  program[:type]
end
raise 'YF regular roof missing arrays or sweeps' unless roof_programs.include?('copy_along') && roof_programs.include?('follow_me')
measurements={}
roles.each do |role|
  path=paths.fetch(role)
  old, = G.resolve(parts,root,path)
  actual_recipe,_ = G.replace_subtrees(base,[{path:path,recipe:other}])
  indexes=G.index(actual_recipe)
  chosen, placement=G.resolve(indexes,root,path)
  target, target_placement=G.resolve(other_parts,root,path)
  raise "wrong regenerated source: #{role}" unless signature(chosen,indexes,{})==signature(target,other_parts,alternate_hash)
  raise "lost placement: #{role}" unless [placement['transform'],placement['origin']]==[target_placement['transform'],target_placement['origin']]
  original, original_ref=G.resolve(parts,root,path)
  changed=signature(original,parts,original_hash)!=signature(target,other_parts,alternate_hash) ||
    [original_ref['transform'], original_ref['origin']] != [target_placement['transform'],target_placement['origin']]
  raise "rule edit did not affect #{role}" unless changed
  parent,=G.resolve(parts,root,path[0...-1])
  rewritten,=G.resolve(indexes,root,path[0...-1])
  untouched=parent['assembly']['children'].reject { |ref| G.occurrence(ref)==path.last }
  raise "unrelated siblings changed: #{role}" unless (untouched - rewritten['assembly']['children']).empty?
  measurements[role]={path:path,unchanged_direct_siblings:untouched.size}
end
# Exercise the actual regeneration callback through a root parameter edit,
# a manual descendant edit, and the root's occurrence-specific override.
rendered = []
AlmaSketchupMCP::TimberPartGraph.define_singleton_method(:render) do |definition, recipe, part_id:, material_map:, procedure_output:, retained_children:, retained_leaf_inputs:|
  raise unless procedure_output
  rendered << [definition, recipe, part_id, material_map]
  idx = G.index(recipe)
  made = {}
  populate = lambda do |current, node|
    current.entities = EntityList.new
    template = retained_leaf_inputs[node.fetch('id')]
    if template
      current.entities.add_copy(template.control_entities, transform:Geom::Transformation.new)
      next
    end
    node.fetch('assembly').fetch('children').each do |edge|
      child = idx.fetch(edge.fetch('part_id'))
      if child['assembly']
        kept = retained_children.dig(node.fetch('id'), G.occurrence(edge))
        if kept
          current.entities << Sketchup::ComponentInstance.new(G.occurrence(edge), kept)
          next
        end
        unless made.key?(child['id'])
          made[child['id']] = NativeDefinition.new(child['name'])
          populate.call(made[child['id']], child)
        end
        current.entities << Sketchup::ComponentInstance.new(G.occurrence(edge),made[child['id']])
      else
        current.entities << Sketchup::Face.new(child.fetch('shape'))
      end
    end
  end
  populate.call(definition,idx.fetch(part_id))
  rendered.last << made.size << retained_leaf_inputs
  true
end
root_procedure = Sketchup.registered.fetch(Y::ROOT)
global_parameters = hall.get_procedure_parameters.merge('chi_mm'=>330)
outcome = root_procedure.run(definition:hall, parameters:global_parameters)
raise 'Child attached during parent procedure callback' if hall.entities.any? { |e| e.definition.procedural? }
Y.finish_projection!(hall)
raise "root regeneration failed: #{outcome.inspect}" unless outcome == true
raise 'a regenerated hall lost editable assemblies' unless hall.entities.all? { |e| e.definition.procedural? }
raise 'whole-hall edit did not use changed rule' unless rendered.last[1].equal?(other)
width_parameters = hall.get_procedure_parameters.merge('middle_bay_chi'=>28)
raise 'wider hall failed' unless root_procedure.run(definition:hall, parameters:width_parameters) == true
Y.finish_projection!(hall)
width_inputs = rendered.last.fetch(5)
raise 'Widening copied every native raw mesh' unless width_inputs.size > 500
root_children = hall.entities.map(&:definition)
raise 'Widening reused a stale parameter shell' unless root_children.all? { |d| d.get_procedure_parameters['middle_bay_chi'] == 28 }
# Changing a window in a complete hall must construct only its addressed
# path. Count the actual new recipe definitions passed to the fake renderer.
west_path = [root+'-enclosure',root+'-front-opening-0']
east_path = [root+'-enclosure',root+'-front-opening-4']
window_params = hall.get_procedure_parameters.merge(Y::OVERRIDES=>JSON.generate([{path:west_path,parameters:{bars:9}}]))
raise 'local window callback failed' unless root_procedure.run(definition:hall,parameters:window_params) == true
Y.finish_projection!(hall)
window_new_definitions = rendered.last.fetch(4)
raise "Local window copied #{window_new_definitions} definitions" unless window_new_definitions.between?(2,50)
[west_path,east_path].zip([9,25]).each do |steps,bars|
  edited = steps.inject(hall) { |parent,name| parent.entities.find { |instance| instance.name==name }.definition }
  raise 'Local window dimensions reached the wrong occurrence' unless edited.get_procedure_parameters.fetch('bars') == bars
end
# Replay the actual default Agent plans. Count physical mullion instances in
# the native callback outputs after the frame edit and after the hall resize.
edit_parameters = window_params
member_replay = {}
contract.fetch('member_replay').each do |label, change|
  edit_parameters = edit_parameters.merge(change)
  raise "Agent #{label} callback failed" unless root_procedure.run(definition:hall, parameters:edit_parameters) == true
  Y.finish_projection!(hall)
  enclosure = hall.entities.find { |instance| instance.name == west_path.first }.definition
  counts = (0..4).map do |bay|
    opening = enclosure.entities.find { |instance| instance.name == "#{root}-front-opening-#{bay}" }.definition
    opening.entities.grep(Sketchup::ComponentInstance).count { |member| member.name.include?('-mullion-') }
  end
  raise "Agent #{label} changed a window: #{counts.inspect}" unless counts == [9,25,0,25,25]
  member_replay[label] = counts
end
tile_path=paths.fetch('pan_tile_surface')
local_parameters=hall.get_procedure_parameters.merge(Y::OVERRIDES=>JSON.generate([{path:tile_path,parameters:{chi_mm:330}}]))
outcome=root_procedure.run(definition:hall, parameters:local_parameters)
Y.finish_projection!(hall)
raise "member regeneration failed #{outcome.inspect}" unless outcome==true
unchanged = hall.control_entities.find { |instance| instance.name != tile_path.first }
sibling = hall.entities.find { |instance| instance.name == unchanged.name }
raise 'Local edit rebuilt an unchanged assembly' unless sibling.definition.equal?(unchanged.definition)
edited_branch = hall.entities.find { |instance| instance.name == tile_path.first }
original_branch = hall.control_entities.find { |instance| instance.name == tile_path.first }
raise 'Local edit reused the addressed parent' if edited_branch.definition.equal?(original_branch.definition)
actual_parts=G.index(rendered.last[1])
actual, actual_ref=G.resolve(actual_parts,root,tile_path)
expected, expected_ref=G.resolve(other_parts,root,tile_path)
raise 'root callback changed the wrong tile' unless signature(actual,actual_parts,{})==signature(expected,other_parts,alternate_hash) &&
  [actual_ref['origin'], actual_ref['transform']] == [expected_ref['origin'], expected_ref['transform']]
column_path=paths.fetch('column')
column,=G.resolve(parts,root,column_path)
column_def=definitions.fetch(column['id'])
# The regenerated visible parts have native callbacks, and a local edit on
# such a child is preserved when the parent regenerates again.
find_output = lambda do |root_def, path|
  path.inject(root_def) { |current,step| current.entities.grep(Sketchup::ComponentInstance).find { |i| i.name==step }.definition }
end
output_column=find_output.call(hall,column_path)
raise 'missing local column diameter' unless output_column.get_procedure_parameters.fetch('column_diameter_mm') == 717.75
output_column.get_procedure_parameters['column_diameter_mm'] = 850
outcome=root_procedure.run(definition:hall, parameters:local_parameters)
Y.finish_projection!(hall)
raise "local persistence failed #{outcome.inspect}" unless outcome==true
refreshed=find_output.call(hall,column_path)
raise 'regenerated column is static or lost its edited diameter' unless refreshed.procedural? && refreshed.get_procedure_parameters['column_diameter_mm']==850
column_def.get_procedure_parameters['door_height_chi']=11
descendants=Y.edited_descendants(hall,base['parameters'])
raise 'child edit lost in root inputs' unless descendants.any? { |row| row[:children].any? { |c| c[:parameters]['door_height_chi']==11 } }
raise 'empty override changed source' unless G.replace_subtrees(base,[]).first.equal?(base)
begin
  G.replace_subtrees(base,[{path:['missing-id'],recipe:other}])
  raise 'missing occurrence accepted'
rescue ArgumentError => e
  raise unless e.message.include?('Unknown')
end
detailed = read.call('detailed-300')
detailed_changed = read.call('detailed-330')
tile_parts = G.index(detailed)
tile_root = detailed.fetch('root_id')
first, second = tile_parts.fetch(tile_root)['assembly']['children']
tile_key = G.occurrence(first)
composed, = G.replace_subtrees(detailed, [{path:[tile_key],recipe:detailed_changed}])
revised = G.index(composed)
tile, ref = G.resolve(revised,tile_root,[tile_key])
expected_tile, expected_ref = G.resolve(G.index(detailed_changed),tile_root,[tile_key])
raise 'selected closed tile differs from original rule' unless signature(tile,revised,{}) == signature(expected_tile,G.index(detailed_changed),{}) &&
  [expected_ref['origin'],expected_ref['transform']]==[ref['origin'],ref['transform']]
raise 'adjacent closed tile changed' unless revised.fetch(tile_root)['assembly']['children'][1]==second
measurements['pan_tile']={path:[tile_key],unchanged_direct_siblings:1,representation:'detailed'}
puts JSON.generate({member_replay_window_counts:member_replay,summary_cost:summary_cost,window_edit_created_definitions:window_new_definitions,wider_hall_shared_leaf_inputs:width_inputs.size,column_diameter_mm:850,moon_beam_section_mm:[520,810],bracket_fen_mm:18,regenerated_children_procedural:true,local_value_preserved_on_parent_regeneration:true,assemblies:sections.size,attached_definitions:definitions.size,families:Sketchup.registered.size,checked_members:measurements})
