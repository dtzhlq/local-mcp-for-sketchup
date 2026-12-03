# frozen_string_literal: true

require 'minitest/autorun'
module Sketchup
  class Procedure
    attr_reader :id
    def initialize(id:, description:, version:)
      @id = id
    end
  end
  class ComponentInstance
    attr_accessor :name, :definition
    def initialize(name, definition)
      @name, @definition = name, definition
    end
  end
  class << self
    def register_procedure(procedure)
      registered[procedure.id] = procedure
    end
    def registered
      @registered ||= {}
    end
  end
end
module Geom
  class Transformation
    def self.translation(point); point; end
  end
end
module UI
  def self.show_inspector(_name); true; end
end
require_relative '../../sketchup_plugin/alma_sketchup_mcp/timber_procedures'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/timber_generic_procedures'

class TimberProcedureTest < Minitest::Test
  T = AlmaSketchupMCP::TimberProcedures
  Definition = Struct.new(:width) do
    def procedural?; true; end
    def get_attribute(_dict, _key); T::WINDOW; end
    def get_procedure_parameters; {width_mm: width}; end
  end
  def setup
    @family = Sketchup.registered.fetch(T::WINDOW)
    @parent = Sketchup.registered.fetch(T::BAY)
    @inputs = T::WINDOW_ROLES.map { |key| Sketchup::ComponentInstance.new(key, Definition.new(1000)) }
  end
  def test_lattice_uses_clear_width_and_regular_spacing
    parts = []
    T.stub(:box, ->(_entities, *spec) { parts << spec }) do
      T.make_window(nil, 'width_mm'=>1000.0,'height_mm'=>1200.0,'bars'=>9)
    end
    bars = parts.drop(4)
    assert_equal 9, bars.length
    assert_in_delta 144, bars[0][1] + 12
    assert_in_delta 856, bars[-1][1] + 12
    assert_equal bars.map { |bar| bar[4,3] }.uniq, [[24,35.0,1090]]
    assert_kind_of Array, @family.validate(parameters: {width_mm:300,bars:16})
  end
  def test_bay_validates_editable_window_controls_and_span_before_regeneration
    assert_equal true, @parent.validate(parameters: {}, control_entities: @inputs)
    assert_kind_of Array, @parent.validate(parameters: {}, control_entities: @inputs.reverse.take(1))
    @inputs[0].definition.width = 1250
    assert_kind_of Array, @parent.validate(parameters: {bay_width_mm:2400}, control_entities: @inputs)
    @inputs[0].name = 'right_window'
    assert_kind_of Array, @parent.validate(parameters: {}, control_entities: @inputs)
  end
  def test_single_window_remains_selected_for_entity_info
    peer = Object.new
    initial = Struct.new(:instances).new([:window, peer])
    isolated = Struct.new(:instances) { def procedural?; true; end }.new([:window])
    window = Sketchup::ComponentInstance.new('left_window', initial)
    window.define_singleton_method(:make_unique) { self.definition = isolated }
    root = Struct.new(:definition).new(Struct.new(:instances).new([:bay]))
    selection = [].tap { |array| array.define_singleton_method(:add) { |entity| self << entity } }
    model = Struct.new(:active_path, :selection) do
      def start_operation(*); end
      def commit_operation; end
    end.new([root],selection)
    inspectors = []
    T.stub(:selected_control_window, window) do
      UI.stub(:show_inspector, ->(name) { inspectors << name }) { T.edit_single_window!(model,window) }
    end
    assert_equal [root], model.active_path
    assert_equal [window], model.selection
    assert_equal ['EntityInfo'], inspectors
    assert_same isolated, window.definition
  end
  # Run the product generators with a recorder for their final prism/instance
  # instructions. Both windows start from the same member definition.
  def test_quick_two_windows_and_two_bearings
    component = Struct.new(:get_procedure_parameters)
    control = Struct.new(:definition, :material)
    group = Struct.new(:name,:entities)
    output_class = Class.new(Array) do
      define_method(:add_group) { group.new(nil,self) }
      define_method(:add_instance) { |definition, offset| Struct.new(:name,:definition,:offset).new(nil,definition,offset).tap { |i| self << i } }
    end
    shared = component.new({'width_mm'=>1000, 'height_mm'=>1200, 'bars'=>6})
    windows = T::WINDOW_ROLES.to_h { |role| [role,control.new(shared,nil)] }
    result = []
    record = lambda do |entities,name,profile,extrusion|
      shape={name:name,profile:profile,extrusion:extrusion}
      entities << shape
      shape
    end
    T.stub(:prism,record) do
      [3600,3600,4200].each_with_index do |span,stage|
        windows['left_window'].definition = component.new(shared.get_procedure_parameters.merge('bars'=>9)) if stage==1
        generated = output_class.new
        T.make_bay(generated,{'bay_width_mm'=>span,'depth_mm'=>2400},windows)
        left,right = generated.reject { |entry| entry.is_a?(Hash) }
        assert_equal T::WINDOW_ROLES,[left.name,right.name]
        assert_same shared,right.definition
        assert_operator left.offset[0],:<,right.offset[0]
        bars = [left,right].map do |instance|
          pieces=[]
          T.make_window(pieces,instance.definition.get_procedure_parameters)
          pieces.count { |shape| shape[:name].start_with?('棂-') }
        end
        assert_equal stage.zero? ? [6,6] : [9,6],bars
        solids = generated.grep(Hash).to_h { |shape| [shape[:name],shape] }
        columns = 2.times.map { |i| solids.fetch("column-#{i}-0") }
        centers = columns.map { |c| c[:profile].sum(&:first)/4.0 }
        assert_in_delta span, centers.last-centers.first, 0.001
        columns.each_with_index do |column,i|
          beam=solids.fetch("cross-beam-#{i}")
          assert_in_delta column[:profile].first[2]+column[:extrusion][2],beam[:profile].first[2],0.001
          purlin=solids.fetch('purlin-0')
          assert_in_delta beam[:profile].first[2]+beam[:extrusion][2],purlin[:profile].first[2],0.001
        end
        roof=solids.fetch('roof-panel-0')
        assert_in_delta span+600,roof[:extrusion][0],0.001
        a,b=roof[:profile].first(2)
        eave_z=a[2]+(b[2]-a[2])*(0-a[1])/(b[1]-a[1])
        purlin=solids.fetch('purlin-0')
        assert_in_delta purlin[:profile].first[2]+purlin[:extrusion][2],eave_z,0.001
        result << {bars:bars,span_mm:span,roof_mm:roof[:extrusion][0]}
      end
    end
    assert_equal [{bars:[6,6],span_mm:3600,roof_mm:4200},{bars:[9,6],span_mm:3600,roof_mm:4200},
      {bars:[9,6],span_mm:4200,roof_mm:4800}], result
  end

  def test_registry_and_ui_use_same_parameter_keys
    [T::WINDOW, T::BAY].each do |id|
      ui = JSON.parse(Sketchup.registered.fetch(id).declare_params_and_ui({}))
      schema = AlmaSketchupMCP.native_procedure_family_catalog.fetch(id).fetch('parameters')
      assert_equal ui.keys, schema.keys
      schema.each { |key,spec| assert_equal spec['minimum'], ui.fetch(key).fetch('minValue') if spec.key?('minimum') }
    end
  end
end

class GenericTimberControlTest < Minitest::Test
  T = AlmaSketchupMCP::TimberGenericProcedures

  class Marker
    def initialize(source)
      @source=JSON.generate(source)
    end
    def get_attribute(_dict,key)
      @source if key=='source'
    end
  end

  def test_additive_member_schema_accepts_earlier_native_root_sources
    initial={'bay_lengths'=>'[3000,3000]','topology_changes'=>'[]'}
    source={'task'=>{'parameters'=>{'bays'=>[3000,3000]},'assembly'=>{
      'layout'=>{'x_bays_parameter'=>'bays'},'assemblies'=>[]}},'defaults'=>initial}
    edits=T.root_edits(source,initial.merge('member_overrides'=>'{"window-B":{"bars":9}}'))
    assert_equal({'window-B'=>{'bars'=>9}},edits.fetch('members'))
  end

  def test_explicit_control_field_can_be_reset_to_the_source_default_after_agent_edit
    source={'slot'=>'window-B','defaults'=>{'bars'=>6}}
    definition=Struct.new(:control_entities,:get_procedure_parameters).new([Marker.new(source)],{'bars'=>6})
    control=Sketchup::ComponentInstance.new('window-B',definition)
    def control.get_attribute(_dict,key)
      '["bars"]' if key=='explicit_fields'
    end
    assert_equal({'bars'=>6},T.member_delta(control))
  end

  def test_second_member_run_reuses_real_output_only_if_its_native_digest_matches
    attrs={['AlmaTimberGeneric','geometry_hash']=>'geometry', ['AlmaTimberGeneric','output_digest']=>'actual'}
    defn=Struct.new(:entities,:model).new([:current_output],Object.new)
    defn.define_singleton_method(:get_attribute) { |dict,key| attrs[[dict,key]] }
    defn.define_singleton_method(:set_attribute) { |dict,key,v| attrs[[dict,key]]=v }
    source={'part_id'=>'joinery','material_map'=>{}}
    recipe={'id'=>'roof'}
    AlmaSketchupMCP.define_singleton_method(:native_procedure_entities_digest) { |_| 'uninitialized' } unless AlmaSketchupMCP.respond_to?(:native_procedure_entities_digest)
    T.stub(:member_recipe,[recipe,'geometry']) do
      renders=0
      renderer=->(*,**_) { renders+=1 }
      AlmaSketchupMCP::TimberPartGraph.stub(:render,renderer) do
        AlmaSketchupMCP.stub(:native_procedure_entities_digest,'actual') { T.generate_member(defn,source,{}) }
        assert_equal 0,renders
        AlmaSketchupMCP.stub(:native_procedure_entities_digest,'changed') { T.generate_member(defn,source,{}) }
        assert_equal 1,renders
        AlmaSketchupMCP.stub(:native_procedure_entities_digest,'changed') { T.generate_member(defn,source,{}) }
        assert_equal 1,renders
      end
    end
  end

  def test_reentrant_parent_callback_only_builds_the_new_definitions_once_after_returning
    events=[]
    definition=Object.new
    definition.define_singleton_method(:get_attribute) { |_,_| 'alma.timber.assembly' }
    definition.define_singleton_method(:get_procedure_parameters) { {} }
    key=[:root,'4200,3000']
    first=lambda do
      ready=T.prepared(definition,key) do
        events << :build
        # Attaching a child can make the native manager call its parent again.
        assert_nil T.prepared(definition,key) { flunk 'recursive generation' }
        { 'roof'=>:new_geometry }
      end
      events << :published if ready
      ready
    end
    definition.define_singleton_method(:run_procedures) do |mode|
      raise unless mode==:force
      first.call
    end
    native=->(_definition,_family,_params,&apply) { apply.call }
    AlmaSketchupMCP.stub(:checked_native_generation,native) do
      assert_nil first.call
      assert_empty events
      T.finish_deferred!(definition)
      T.finish_deferred!(definition)
    end
    assert_equal [:build,:published],events
  end

  def test_root_reuses_existing_occurrences_and_only_rebinds_a_changed_definition
    definition=Struct.new(:entities,:control_entities).new([],[])
    prim=Struct.new(:entities,:digest) do
      def get_attribute(_dict,key); digest if key=='geometry_hash'; end
      def valid?; true; end
    end
    base=prim.new([:face],'original')
    new_def=prim.new([:face],'replacement')
    instance_class=Class.new(Sketchup::ComponentInstance) do
      attr_reader :slot
      def initialize(slot,definition); @slot=slot; @definition=definition; end
      def get_attribute(_dict,key); slot if key=='slot'; end
    end
    window=instance_class.new('window',base)
    column=instance_class.new('column',base)
    definition.entities.replace([window,column])
    controls={'window'=>instance_class.new('window',new_def),'column'=>instance_class.new('column',base)}
    slots=[['window','replacement'],['column','original']].map { |id,hash| {'id'=>id,'part_id'=>id,'geometry_hash'=>hash,'placement'=>{}} }
    T.stub(:eval_root,[{'native_slots'=>slots},{},controls]) do
      T.stub(:placement,:identity) do
        updates=[]
        sync=lambda do |instance,_control,required,_transform|
          unless instance.definition==required
            updates << instance.slot
            instance.definition=required
          end
        end
        T.stub(:synchronize_output,sync) do
          AlmaSketchupMCP.stub(:native_output_has_face?,true) do
            2.times { T.generate_root(definition,{}, {}) }
          end
        end
        assert_same window,definition.entities.first
        assert_same column,definition.entities.last
        assert_equal ['window'],updates
      end
    end
  end

  def test_unique_control_keeps_authored_id_and_definition_when_visible_output_is_older
    member=Struct.new(:control_entities,:instances,:tagged_id) do
      def procedural?; true; end
      def get_attribute(_dict,key)
        return 'alma.timber.generic.joinery_panel' if key=='native_procedure_type'
        tagged_id if key=='authored_slot'
      end
    end
    make_instance=lambda do |definition,slot|
      i=Sketchup::ComponentInstance.new('copy',definition)
      i.define_singleton_method(:get_attribute) { |_dict,key| slot if key=='slot' }
      i.define_singleton_method(:locked?) { false }
      definition.instances << i
      i
    end
    unique=member.new([Marker.new('slot'=>'window-B')],[],nil)
    control=make_instance.call(unique,nil)
    prior=make_instance.call(member.new([],[],'window-B'),'window-B')
    root=Struct.new(:entities,:control_entities).new([prior],[control])
    assert_same control,T.synchronize_control!(root,'window-B')
    assert_same unique,control.definition
    dup=make_instance.call(member.new([],[],'window-B'),'window-B')
    assert_raises(ArgumentError) { T.index_controls([control,dup]) }
  end

  def test_explicit_control_geometry_is_copied_natively_with_its_placement
    input=Struct.new(:entities).new([:profile_face,:curve,:nested_component])
    marker=Struct.new(:definition,:transformation).new(input,:local_placement)
    output=Class.new(Array) do
      alias clear! clear
      def add_copy(objects,transform:); self << [objects,transform]; end
    end.new
    T.copy_static_controls(Struct.new(:entities).new(output),marker,[:hand_drawn_face])
    assert_equal [input.entities,:local_placement],output.first
    assert_equal [:hand_drawn_face],output.last.first
    assert_instance_of Geom::Transformation,output.last.last
  end

  def test_recompiling_a_member_never_replaces_locally_sculpted_source_geometry
    definition=Struct.new(:entities).new([:face])
    def definition.get_attribute(_dict,key); 'original-shape' if key=='seed_control_digest'; end
    source={'static_seed'=>true,'slot'=>'custom-panel'}
    T.stub(:static_controls,[:marker,[]]) do
      T.stub(:control_shape_digest,'hand-edited-shape') do
        T.stub(:member_recipe,[{},'recompiled']) do
          error=assert_raises(ArgumentError) { T.generate_member(definition,source,{'width_mm'=>900}) }
          assert_match(/custom-panel/,error.message)
          assert_equal [:face],definition.entities
        end
      end
    end
  end

  def test_visible_parameters_and_original_control_have_distinct_roles
    registry=AlmaSketchupMCP.native_procedure_family_catalog
    assert_equal 11,registry.keys.count { |id| id.start_with?('alma.timber.generic.') }
    root=Sketchup.registered.fetch('alma.timber.assembly')
    keys={'bay_lengths'=>'[3000,3000]','member_overrides'=>'{}'}
    state=root.get_widget_states(parameters:keys)
    assert_equal true,state.fetch('bay_lengths')[:visible]
    assert_equal false,state.fetch('member_overrides')[:visible]
    assert_equal 'int',JSON.parse(Sketchup.registered.fetch('alma.timber.generic.joinery_panel').declare_params_and_ui({})).fetch('bars').fetch('valueType')
  end
end
