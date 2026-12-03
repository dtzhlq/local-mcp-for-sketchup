# frozen_string_literal: true
require 'minitest/autorun'
module Sketchup
  class Procedure
    def initialize(id:,description:,version:); end
  end
  def self.register_procedure(_); true; end
  class << self; attr_accessor :active_model; end
  class ComponentInstance
    attr_reader :name,:definition,:persistent_id
    attr_accessor :locked
    def initialize(name,definition,pid); @name,@definition,@persistent_id=name,definition,pid; end
    def locked?; !!locked; end
  end
end
module UI
  class << self; attr_accessor :answer,:panel; end
  def self.inputbox(*_); answer; end
  def self.show_inspector(name); self.panel=name; end
end
require_relative '../../sketchup_plugin/alma_sketchup_mcp/yf_dian_procedures'
module AlmaSketchupMCP
  def self.with_atomic_model_transaction(_model,_label); yield; end
  def self.apply_native_procedure(*); raise 'unexpected write'; end
end
class YfMemberEditTest < Minitest::Test
  Y=AlmaSketchupMCP::YfDianProcedures
  D=Struct.new(:kind,:params,:entities) do
    def procedural?; !!kind; end
    def get_attribute(_dict,_key); kind; end
    def get_procedure_parameters; params; end
  end
  PidPath=Struct.new(:items) do
    def valid?; true; end
    def to_a; items; end
  end
  TestModel=Struct.new(:selection,:active_path,:owners) do
    def instance_path_from_pid_path(path)
      raise 'bad occurrence' unless path==owners.map(&:persistent_id).join('.')
      YfMemberEditTest::PidPath.new(owners)
    end
  end
  def inst(id,k,pid,values={},children=[])
    Sketchup::ComponentInstance.new(id,D.new(k,values,children),pid)
  end
  def setup
    kind=Y::PREFIX+'member.lattice_window'
    @window=inst('front-west',kind,45,{'bars'=>6})
    @peer=Sketchup::ComponentInstance.new('front-east',@window.definition,46)
    @section=inst('walls',Y::PREFIX+'assembly.enclosure',31,{},[@window,@peer])
    @existing=[{'path'=>%w[frame column], 'parameters'=>{'column_diameter_mm'=>800}}]
    @hall=inst('hall',Y::ROOT,10,{Y::OVERRIDES=>JSON.generate(@existing)},[@section])
    # The selected hall is inside one placement of an ordinary shared outer component.
    @outer=inst('outer',nil,7,{},[@hall])
    @model=TestModel.new([@window],[@outer,@hall,@section],[@outer,@hall])
    Sketchup.active_model=@model
    UI.answer=[9]
  end
  def test_cancel_or_close_without_change
    [false,[6]].each do |input|
      UI.answer=input
      assert_nil Y.edit_selected_member(@model,@window)
      assert_equal [@outer,@hall,@section], @model.active_path
    end
  end
  def test_menu_edit_targets_occurrence_through_shared_ordinary_parent
    handler=lambda do |model,op,results:|
      assert_equal @model,model
      assert_equal [],results
      assert_nil model.active_path
      assert_equal 'single',op.fetch('instance_policy')
      assert_equal 'pid:7.10',op.fetch('entity_path')
      assert_equal @existing+[{'path'=>%w[walls front-west],'parameters'=>{'bars'=>9}}],
        JSON.parse(op.fetch('parameters').fetch(Y::OVERRIDES))
      window=inst('front-west',@window.definition.kind,55,{'bars'=>9})
      section=inst('walls',@section.definition.kind,32,{},[window,@peer])
      inst('hall',Y::ROOT,11,{},[section])
    end
    AlmaSketchupMCP.stub(:apply_native_procedure,handler){Y.edit_selected_member(@model,@window)}
    assert_equal 6,@peer.definition.params.fetch('bars')
  end
  def test_invalid_input_or_locked_ancestor_stops_before_open_context_changes
    UI.answer=[0]
    assert_raises(ArgumentError){Y.edit_selected_member(@model,@window)}
    UI.answer=[9]
    @outer.locked=true
    assert_raises(ArgumentError){Y.edit_selected_member(@model,@window)}
    assert_equal [@outer,@hall,@section],@model.active_path
  end
  def test_opening_menu_and_choosing_definition_does_not_modify_the_model
    items={}
    menu=Object.new
    menu.define_singleton_method(:add_item){|label,&block| items[label]=block}
    Y.add_member_menu(menu)
    assert_equal ['仅编辑此构件的尺寸','编辑共享定义（图元信息）'],items.keys
    items.values.last.call
    assert_equal 'EntityInfo',UI.panel
    assert_equal [@outer,@hall,@section],@model.active_path
    assert_equal 6,@window.definition.params.fetch('bars')
  end
end

module Geom
  class Transformation; end
end

class YfRoofProgramEditTest < Minitest::Test
  Hall = AlmaSketchupMCP::YfDianProcedures
  Linear = AlmaSketchupMCP::TimberLinearProcedures

  class Entities < Array
    alias clear! clear

    def add_copy(source, transform:)
      concat(source)
    end
  end

  # The group wraps the built-in procedure. YF semantic children are component
  # instances. The two kinds follow different paths during regeneration.
  MeshGroup = Struct.new(:definition)

  class Definition
    attr_reader :name, :entities, :control_entities, :parameters, :attributes

    def initialize(name, parameters = {})
      @name = name
      @entities = Entities.new
      @control_entities = Entities.new
      @parameters = parameters
      @attributes = {}
    end

    def get_attribute(dictionary, key, default = nil)
      attributes.fetch([dictionary, key], default)
    end

    def get_procedure_parameters
      parameters
    end

    def procedural?
      true
    end
  end

  def timber(name)
    definition = Definition.new(name)
    definition.attributes[[Hall::DICT, 'source']] = JSON.generate({
      'parameters' => {}, 'path' => [name],
      'projection' => false, 'native_roof_programs' => true
    })
    definition
  end

  def place(owner, name, child)
    owner << Sketchup::ComponentInstance.new(name, child, child.object_id)
  end

  def mesh_group(count)
    program = Definition.new('Copy Along', { 'count' => count })
    program.attributes[[Linear::DICT, 'control_digest']] = 8
    shell = Definition.new('tile mesh')
    shell.attributes[[Linear::DICT, 'container']] = true
    place(shell.entities, 'array', program)
    MeshGroup.new(shell)
  end

  def tile(output_count)
    member = timber('tile row')
    member.attributes[[Linear::DICT, 'has_rules']] = true
    member.control_entities << mesh_group(8)
    member.entities << mesh_group(output_count)
    member
  end

  def regenerate(member)
    # Geometry is identical across this fixture. Only the native distribution
    # count differs between the original template and the independent output.
    count_digest = ->(program) { program.get_procedure_parameters.fetch('count') }
    Linear.stub(:control_digest, count_digest) { Hall.regenerate(member, {}) }
  end

  def output_count(member)
    child = member
    until child.parameters.key?('count')
      child = child.entities.fetch(0).definition
    end
    child.parameters.fetch('count')
  end

  def assert_preserves_local_edit(member)
    assert_equal 9, output_count(member)
    error = assert_raises(ArgumentError) { regenerate(member) }
    assert_includes error.message, 'tile row'
    assert_equal 9, output_count(member)
  end

  def test_recomputing_tile_keeps_independent_array_count
    assert_preserves_local_edit(tile(9))
  end

  def test_recomputing_hall_checks_original_bay_and_keeps_nested_array_count
    hall = timber('hall')
    original = timber('original bay')
    edited = timber('independent bay')
    place(original.entities, 'tile', tile(8))
    place(edited.entities, 'tile', tile(9))
    place(hall.control_entities, 'bay', original)
    place(hall.entities, 'bay', edited)

    assert_preserves_local_edit(hall)
  end

  def test_unmodified_tile_regenerates_from_its_input
    member = tile(8)
    assert regenerate(member)
    assert_equal 8, output_count(member)
    assert_same member.control_entities.first, member.entities.first
  end
end
