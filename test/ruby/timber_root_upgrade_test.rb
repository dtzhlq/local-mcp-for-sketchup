# frozen_string_literal: true
require 'minitest/autorun'
require 'json'

# Native-like instance ownership, attribute storage and make_unique in memory.
# The production assemblers and source-bound conversion are exercised together.
module Geom
  class Transformation; end
end
module Sketchup
  class Procedure
    attr_reader :id
    def initialize(id:,description:,version:)
      @id=id
    end
  end
  def self.register_procedure(procedure)
    procedure
  end
  class Face; end
  class Group; end
  class ComponentInstance
    attr_accessor :name, :material, :transformation
    attr_reader :definition, :parent
    def initialize(parent, definition, name)
      @parent, @name, @attributes = parent, name, {}
      @transformation = :authored_placement
      self.definition = definition
    end
    def set_attribute(dict,key,value)
      @attributes[[dict,key]] = value
    end
    def get_attribute(dict,key)
      @attributes[[dict,key]]
    end
    def definition=(value)
      @definition.instances.delete(self) if @definition
      @definition = value
      value.instances << self
    end
    def make_unique
      self.definition = definition.duplicate if definition.instances.size > 1
      self
    end
    def locked?
      false
    end
  end
end

require_relative '../../sketchup_plugin/alma_sketchup_mcp/timber_root_upgrade'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/timber_generic_procedures'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/yf_dian_procedures'

class TimberRootUpgradeTest < Minitest::Test
  class Entities < Array
    def initialize(definition)
      super()
      @definition = definition
    end
    def add_instance(definition, _transform)
      item=Sketchup::ComponentInstance.new(@definition,definition,'')
      self << item
      item
    end
  end
  class Definition
    attr_reader :model,:instances,:entities,:name,:parameters
    def initialize(model,name)
      @model,@name,@instances,@attributes = model,name,[],{}
      @entities=Entities.new(self)
    end
    def duplicate
      copy=Definition.new(model,name+' isolated')
      entities.each do |child|
        if child.is_a?(Sketchup::Face)
          copy.entities << Sketchup::Face.new
          next
        end
        row=copy.entities.add_instance(child.definition,child.transformation)
        row.name=child.name
        row.material=child.material
      end
      copy
    end
    def set_attribute(dict,key,value)
      @attributes[[dict,key]]=value
    end
    def get_attribute(dict,key)
      @attributes[[dict,key]]
    end
    def attach_procedure(type,params)
      @procedure=type
      @parameters=params
    end
    # These tests exercise ownership across conversion. The host double projects
    # its authored control geometry unchanged when the bridge forces a callback.
    def run_procedures(mode)
      raise "unexpected run mode #{mode}" unless mode == :force
      args={definition:self, model:model, parameters:parameters}
      AlmaSketchupMCP.observe_native_family_callback(:run,args,@procedure) { true }
      nil
    end
    def get_procedure_parameters
      parameters
    end
    def procedural?
      !!@procedure
    end
  end
  Model=Struct.new(:materials,:definitions,:snapshot,:merkle_graph,:revision)
  # Stand in for the snapshot provider. The conversion uses its real validation
  # against the captured revision, selected instance and definition subtree.
  def AlmaSketchupMCP.snapshot(model, include_detail_evidence:, native_detail:)
    raise 'unexpected display summary during source verification' if include_detail_evidence || native_detail != :revision
    model.snapshot
  end
  def AlmaSketchupMCP.model_revision_merkle_graph(model, snapshot)
    raise 'different snapshot' unless snapshot.equal?(model.snapshot)
    model.merkle_graph
  end
  def AlmaSketchupMCP.session_model_revision_report(model, snapshot, merkle_graph:)
    raise 'different snapshot' unless snapshot.equal?(model.snapshot) && merkle_graph.equal?(model.merkle_graph)
    model.revision
  end
  def AlmaSketchupMCP.entity_id(instance)
    instance.name
  end
  def AlmaSketchupMCP.entity_persistent_id(definition)
    definition.object_id.to_s
  end

  def setup
    @model=Model.new({'source-oak'=>:oak})
    defs=Object.new
    model=@model
    defs.define_singleton_method(:add) { |name| Definition.new(model,name) }
    @model.definitions=defs
    @root=Definition.new(@model,'authored-root')
    @part=Definition.new(@model,'authored-member')
    @leaf=Definition.new(@model,'underlying-geometry')
    @leaf.entities << Sketchup::Face.new
    @part.entities.add_instance(@leaf,:identity).name='frame-leaf'
    @member=@root.entities.add_instance(@part,:translation)
    @member.name='h-frame'
    @member.material=:inner_finish
    @selected=Sketchup::ComponentInstance.new(@model,@root,'selected')
    @selected.material=:outer_finish
    @peer=Sketchup::ComponentInstance.new(@model,@root,'peer')
    @binding={'kind'=>'traditional_assembly','id'=>'h','parameters'=>{'height'=>2000},
      'assembly'=>{'layout'=>{},'assemblies'=>[{'id'=>'frame','family'=>'frame_grid'}]}}
    @source={'task'=>@binding,'materials'=>{'Detail_Oak'=>'source-oak'},'rule_binding'=>{'id'=>'fixture'},
      'rendering_version'=>'traditional-render.v1'}
    @recipe={'root_id'=>'h','rule_binding'=>@source['rule_binding'],'recipe_signature'=>'generic-rule',
      'native_member_fields'=>{},'provenance'=>{'rendering_version'=>'traditional-render.v1'},'parameters'=>{'chi_mm'=>300},
      'parts'=>[{'id'=>'h','role'=>'yingzao_fashi_dian','assembly'=>{'children'=>[{'part_id'=>'h-frame'}]}},
        {'id'=>'h-frame','role'=>'timber_frame','material'=>'Detail_Oak','assembly'=>{'children'=>[]}}],
      'native_slots'=>[{'id'=>'frame','family'=>'frame_grid','part_id'=>'h-frame','placement'=>{'part_id'=>'h-frame'},
        'geometry_hash'=>'fixture','parameters'=>{'column_height_mm'=>2000}}]}
  end
  def test_generic_attaches_through_real_builder_only_to_private_root
    @selected.make_unique
    AlmaSketchupMCP::TimberRuleCompiler.stub(:compile,@recipe) do
      AlmaSketchupMCP::TimberRootUpgrade.attach!(@model,@selected,{'timber_source'=>@source})
    end
    assert_equal 'alma.timber.assembly',@selected.definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
    assert @selected.definition.entities.first.definition.procedural?
    assert_equal :inner_finish,@selected.definition.entities.first.material
    assert_equal :outer_finish,@selected.material
    assert_equal :authored_placement,@selected.transformation
    refute @peer.definition.procedural?
    refute @peer.definition.entities.first.definition.procedural?
    seed=@selected.definition.entities.first.definition.entities.first.definition
    refute_same @peer.definition.entities.first.definition,seed
  end
  def test_yf_attaches_through_real_builder_preserves_duplicate_child_sharing
    second=@root.entities.add_instance(@part,:second)
    second.name='frame-second'
    @recipe['parts'][0]['assembly']['children'] << {'part_id'=>'h-frame','instance_id'=>'frame-second'}
    @source['task']={'kind'=>'traditional_timber','id'=>'h','parameters'=>{'chi_mm'=>300}}
    @source['rule_binding']={'id'=>'rule','version'=>1,'sha256'=>'digest'}
    @source['rendering_version']='timber-render.v1'
    @recipe['provenance']={'rule_id'=>'rule','rule_version'=>1,'rule_hash'=>'digest','rendering_version'=>'timber-render.v1'}
    @selected.make_unique
    calculated=lambda { |request| assert_equal 'timber-render.v1',request.fetch('rendering_version'); @recipe }
    AlmaSketchupMCP::TimberRuleCompiler.stub(:compile,calculated) do
      AlmaSketchupMCP::TimberRootUpgrade.attach!(@model,@selected,{'timber_source'=>@source})
    end
    assert_equal 'alma.timber.yf_dian.hall',@selected.definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
    children=@selected.definition.entities
    assert_same children[0].definition,children[1].definition
    assert_equal 'alma.timber.yf_dian.assembly.frame',children.first.definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
    assert_equal :inner_finish,children.first.material
    refute @peer.definition.procedural?
    refute @part.procedural?
    assert_equal :outer_finish,@selected.material
    assert_equal :authored_placement,@selected.transformation
  end
  def test_selected_generic_member_keeps_its_material_and_geometry_without_converting_the_peer
    @selected.make_unique
    target=@selected.definition.entities.first
    target.make_unique
    old=target.definition
    @source['member']={'slot'=>'frame','part_id'=>'h-frame','placement_path'=>['h-frame']}
    operation={'procedure_type'=>'alma.timber.generic.frame_grid','timber_source'=>@source}
    AlmaSketchupMCP::TimberRuleCompiler.stub(:compile,@recipe) do
      AlmaSketchupMCP::TimberRootUpgrade.attach!(@model,target,operation)
    end
    assert target.definition.procedural?
    assert_equal :inner_finish,target.material
    assert_same old,target.definition.entities.first.definition
    assert_equal 'alma.timber.generic.frame_grid',target.definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
    refute @peer.definition.entities.first.definition.procedural?
    refute @selected.definition.procedural?
  end

  def test_selected_yf_assembly_uses_its_original_part_path
    @selected.make_unique
    child=@selected.definition.entities.first
    child.make_unique
    @source['task']={'kind'=>'traditional_timber','id'=>'h','parameters'=>{'chi_mm'=>300}}
    @source['rule_binding']={'id'=>'rule','version'=>1,'sha256'=>'digest'}
    @source['rendering_version']='timber-render.v2'
    @source['member']={'part_id'=>'h-frame','placement_path'=>['h-frame']}
    @recipe['provenance']={'rule_id'=>'rule','rule_version'=>1,'rule_hash'=>'digest','rendering_version'=>'timber-render.v2'}
    AlmaSketchupMCP::TimberRuleCompiler.stub(:compile,@recipe) do
      AlmaSketchupMCP::TimberRootUpgrade.attach!(@model,child,{'procedure_type'=>'alma.timber.yf_dian.assembly.frame','timber_source'=>@source})
    end
    assert_equal 'alma.timber.yf_dian.assembly.frame',child.definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
    assert_equal ['h-frame'],JSON.parse(child.definition.get_attribute(AlmaSketchupMCP::YfDianProcedures::DICT,'source'))['path']
    refute @peer.definition.entities.first.definition.procedural?
    refute @selected.definition.procedural?
  end

  def test_revision_reference_and_subtree_are_checked_before_isolating_the_selected_definition
    revision='sha256:'+'a'*64
    subtree='sha256:'+'b'*64
    @model.snapshot={}
    @model.revision={'model_revision'=>revision,'complete'=>true}
    native_geometry={'digest'=>subtree}
    @model.merkle_graph={'definition_reports'=>{"persistent_id:#{@root.object_id}"=>native_geometry}}
    source=@source.merge('root_reference'=>@selected.name, 'definition_name'=>@root.name,
      'subtree_digest'=>subtree, 'model_revision'=>revision, 'source_record_hash'=>'sha256:'+'c'*64)
    op={'entity_path'=>'pid:17','instance_policy'=>'single','procedure_type'=>'alma.timber.assembly','timber_source'=>source}
    verify=lambda { AlmaSketchupMCP::TimberRootUpgrade.verify!(@model,@selected,op) }
    assert verify.call
    @model.revision['complete']=false
    assert_raises(RuntimeError,&verify)
    @model.revision['complete']=true
    @model.revision['model_revision']=subtree
    assert_raises(RuntimeError,&verify)
    @model.revision['model_revision']=revision
    native_geometry['digest']=revision
    assert_raises(RuntimeError,&verify)
    native_geometry['digest']=subtree
    @selected.name='different-object'
    assert_raises(RuntimeError,&verify)
    assert_same @selected.definition,@peer.definition
    refute @root.procedural?
  end

  def test_missing_material_and_shared_root_are_rejected
    operation={'timber_source'=>@source}
    assert_raises(RuntimeError){AlmaSketchupMCP::TimberRootUpgrade.attach!(@model,@selected,operation)}
    @selected.make_unique
    @model.materials.clear
    AlmaSketchupMCP::TimberRuleCompiler.stub(:compile,@recipe) do
      assert_match(/materials/,assert_raises(RuntimeError){AlmaSketchupMCP::TimberRootUpgrade.attach!(@model,@selected,operation)}.message)
    end
    refute @peer.definition.procedural?
    refute @selected.definition.procedural?
  end

  def test_cross_assembly_sharing_is_preserved_only_when_all_owners_are_inside
    @selected.make_unique
    root = @selected.definition
    inner_a = Definition.new(@model, 'west')
    inner_b = Definition.new(@model, 'east')
    roof_tile = Definition.new(@model, 'internal repeated tile')
    roof_tile.entities << Sketchup::Face.new
    west_tile = inner_a.entities.add_instance(roof_tile, :west)
    east_tile = inner_b.entities.add_instance(roof_tile, :east)
    root.entities.add_instance(inner_a, :west)
    root.entities.add_instance(inner_b, :east)
    # This leaf is shared with another root through an externally owned
    # ancestor, even though its only immediate parent is that one ancestor.
    outside_ancestor = @peer.definition.entities.first.definition
    external_leaf = outside_ancestor.entities.first.definition
    assert_same external_leaf, @leaf

    AlmaSketchupMCP::TimberRootUpgrade.isolate_children!(root)

    assert_same roof_tile, west_tile.definition
    assert_same roof_tile, east_tile.definition
    assert_equal 2, roof_tile.instances.size
    refute_same outside_ancestor, root.entities.first.definition
    refute_same external_leaf, root.entities.first.definition.entities.first.definition
    assert_same external_leaf, @peer.definition.entities.first.definition.entities.first.definition
  end
end
