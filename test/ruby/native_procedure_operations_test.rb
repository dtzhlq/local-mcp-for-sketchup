# frozen_string_literal: true
require 'minitest/autorun'
require 'tmpdir'
require 'open3'
require 'rbconfig'
$LOAD_PATH.unshift(File.join(__dir__, 'support'))
require_relative '../../sketchup_plugin/alma_sketchup_mcp'

# Keep transaction diagnostics away from the user's running bridge state.
NATIVE_PROCEDURE_TEST_STATE_DIR = Dir.mktmpdir('native-procedure-ruby-')
AlmaSketchupMCP.send(:remove_const, :STATE_DIR)
AlmaSketchupMCP.const_set(:STATE_DIR, NATIVE_PROCEDURE_TEST_STATE_DIR)
Minitest.after_run { FileUtils.remove_entry(NATIVE_PROCEDURE_TEST_STATE_DIR) }

# These fakes exercise the bridge's ownership and transaction contract. They do
# not claim that SketchUp's native geometric algorithms have been tested.
module Geom
  class Transformation
    def self.translation(_offset); nil; end unless respond_to?(:translation)
  end
  Point3d = Struct.new(:x, :y, :z) unless const_defined?(:Point3d)
end
ProcedureDictionary = Struct.new(:name, :values) do
  def each_pair(&block); values.each_pair(&block); end
end
module ProcedureAttributes
  def attributes; @attributes ||= {}; end
  def set_attribute(dictionary, key, value); (attributes[dictionary] ||= {})[key] = value; end
  def get_attribute(dictionary, key, default = nil); attributes.fetch(dictionary, {}).fetch(key, default); end
  def delete_attribute(dictionary, key); attributes.fetch(dictionary, {}).delete(key); end
  def attribute_dictionaries; attributes.map { |name, values| ProcedureDictionary.new(name, values) }; end
end
class ProcedureEdge < Sketchup::Edge
  include ProcedureAttributes
  attr_reader :persistent_id, :vertices
  def initialize(pid, length = 1)
    @persistent_id = pid
    @vertices = [Geom::Point3d.new(0, 0, 0), Geom::Point3d.new(length, 0, 0)].map { |point| Struct.new(:position).new(point) }
  end
  def length
    Math.sqrt(%i[x y z].sum { |axis| (vertices.last.position.public_send(axis).to_f - vertices.first.position.public_send(axis).to_f)**2 })
  end
  def valid?; true; end
  def faces; []; end
  def soft?; false; end
  def smooth?; false; end
end
module Sketchup
  PROCEDURE_ID_COPY_ALONG = 'native-copy-along'
  PROCEDURE_ID_FOLLOW_ME = 'native-follow-me'
  PROCEDURE_ID_SOLID_TOOLS = 'native-solid-tools'
  class ComponentDefinition
    include ProcedureAttributes
    attr_accessor :name, :entities, :control_entities, :parameters, :procedure_id, :live, :on_set, :runs
    attr_reader :persistent_id, :instances
    def initialize(pid, name = 'definition')
      @persistent_id, @name, @instances, @entities, @control_entities = pid, name, [], [ProcedureEdge.new(pid + 1)], []
      @parameters, @runs = {}, []
    end
    def live_component?; !!@live; end
    def procedural?; !@procedure_id.nil?; end
    def attach_procedure(id, params)
      raise 'already procedural' if procedural?
      @procedure_id = id
      @control_entities = @entities
      @entities = [ProcedureEdge.new(persistent_id + 2)]
      @parameters = params.dup
      true
    end
    def make_non_procedural(retain)
      self.entities = control_entities if retain == :keep_input || entities.empty?
      self.procedure_id = nil
    end
    def get_procedure_parameters; parameters.dup; end
    def set_procedure_parameters(params); @parameters = params.dup; on_set&.call(self); true; end
    def run_procedures(mode); runs << mode; true; end
    def clone_unique
      copy = self.class.new(ProcedureInstance.next_pid, name)
      copy.instance_variable_set(:@attributes, Marshal.load(Marshal.dump(attributes)))
      copy.procedure_id, copy.parameters = procedure_id, parameters.dup
      clone_entities = lambda do |entities|
        entities.map do |entity|
          if entity.is_a?(ProcedureInstance)
            nested = ProcedureInstance.new(entity.definition, ProcedureInstance.next_pid, entity.name)
            nested.instance_variable_set(:@attributes, Marshal.load(Marshal.dump(entity.attributes)))
            nested
          else
            ProcedureEdge.new(ProcedureInstance.next_pid, entity.length)
          end
        end
      end
      copy.entities, copy.control_entities = clone_entities.call(entities), clone_entities.call(control_entities)
      copy
    end
  end
end
class ProcedureInstance < Sketchup::ComponentInstance
  include ProcedureAttributes
  attr_accessor :name, :locked, :transformation
  attr_reader :definition, :persistent_id
  def self.next_pid; @pid = (@pid || 10_000) + 1; end
  def initialize(definition, pid, name = 'instance')
    @persistent_id, @name = pid, name
    @transformation = Struct.new(:matrix) { def to_a; matrix.dup; end }.new([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    self.definition = definition
  end
  def definition=(value)
    @definition.instances.delete(self) if @definition
    @definition = value
    value.instances << self unless value.instances.include?(self)
  end
  def make_unique; self.definition = definition.clone_unique if definition.instances.length > 1; self; end
  def valid?; true; end
  def locked?; !!locked; end
  def explode; raise 'must not explode'; end
end
ProcedurePath = Struct.new(:items) do
  def valid?; !items.empty?; end
  def to_a; items; end
end
class ProcedureModel
  attr_reader :entities, :events
  def initialize; @entities, @events = [], []; end
  def active_entities; entities; end
  def active_path; nil; end
  def instance_path_from_pid_path(path)
    scope, found = entities, []
    path.split('.').each do |pid|
      entity = scope.find { |entry| entry.persistent_id.to_s == pid }
      return nil unless entity
      found << entity
      scope = entity.respond_to?(:definition) ? entity.definition.entities : []
    end
    ProcedurePath.new(found)
  end
  def start_operation(name, _ui)
    events << ['start', name]
    @saved = entities.map(&:definition).uniq.map do |definition|
      [definition, definition.parameters.dup, definition.procedure_id, definition.entities.dup, definition.control_entities.dup,
       definition.control_entities.grep(ProcedureEdge).map { |edge| [edge, edge.length] }]
    end
    true
  end
  def commit_operation; events << ['commit']; true; end
  def abort_operation
    @saved.each do |definition, params, id, output, input, lengths|
      definition.parameters, definition.procedure_id, definition.entities, definition.control_entities = params, id, output, input
      lengths.each { |edge, length| edge.vertices.last.position.x = length }
    end
    events << ['abort']; true
  end
end

class NativeProcedureOperationsTest < Minitest::Test
  def setup
    @model = ProcedureModel.new
    @definition = Sketchup::ComponentDefinition.new(1000)
    wire = Sketchup::ComponentDefinition.new(3000, 'source-wire')
    source = Sketchup::ComponentDefinition.new(4000, 'source')
    source.entities = [ProcedureInstance.new(wire, 401, 'source-geometry')]
    @definition.entities << ProcedureInstance.new(source, 402, 'copied-source')
    @a = ProcedureInstance.new(@definition, 101, 'A')
    @a.set_attribute('AlmaSketchupMCP', 'id', 'A')
    @model.entities << @a
    AlmaSketchupMCP.instance_variable_set(:@native_procedure_results, [])
  end
  def op(name = 'native_procedure_attach', policy = 'single', parameters = { 'distribution' => 'count', 'count' => 5 })
    result = { 'op' => name, 'target_id' => 'A', 'instance_policy' => policy }
    result['procedure_type'] = 'copy_along' if name == 'native_procedure_attach'
    result['parameters'] = parameters unless name == 'native_procedure_recompute'
    result
  end
  def apply(operation = op)
    Sketchup.stub(:version, '27.0.1') { AlmaSketchupMCP.apply_native_procedure(@model, operation) }
  end
  def atomic(operation)
    AlmaSketchupMCP.with_atomic_model_transaction(@model, 'Offline native procedure') do
      apply(operation)
      { 'native_procedure_results' => AlmaSketchupMCP.instance_variable_get(:@native_procedure_results) }
    end
  end
  def share
    @b = ProcedureInstance.new(@definition, 102, 'B')
    @model.entities << @b
  end
  def revision
    result = AlmaSketchupMCP.model_revision_merkle_graph(@model, { 'classification_schemas' => [] })
    assert result['complete'], result['blockers'].inspect
    result['root_digest']
  end
  def test_capability_fails_closed_on_old_host
    refute AlmaSketchupMCP.native_procedure_capabilities['api_available']
    assert_raises(RuntimeError) { AlmaSketchupMCP.apply_native_procedure(@model, op) }
    Sketchup.stub(:version, '27.0.1') do
      assert_equal %w[copy_along follow_me solid_tools], AlmaSketchupMCP.native_procedure_capabilities['supported_types']
    end
  end
  def test_attach_preserves_input_and_reports_marker_parameters_and_units
    original = @definition.entities.first
    apply(op('native_procedure_attach', 'single', { 'distribution' => 'distance', 'distance' => 254.0 }))
    assert_equal 10.0, @definition.parameters['distance']
    assert_same original, @definition.control_entities.first
    summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
    assert summary['complete'], summary.inspect
    assert_equal 254.0, summary['parameters']['distance']
    assert_equal 'copy_along', summary['procedure_type']
    assert_equal [25.4, 0.0, 0.0], summary['control_summary']['edges'].first['endpoints_mm'].last
  end
  def test_update_preserves_manual_path_and_undocumented_inactive_native_parameters
    apply
    @definition.parameters.merge!('distance' => 0, 'gap' => -1, 'private_default' => 7)
    @definition.control_entities.first.vertices.last.position.x = 19
    apply(op('native_procedure_update', 'single', { 'count' => 8 }))
    assert_equal 19, @definition.control_entities.first.length
    assert_equal 8, @definition.parameters['count']
    assert_equal 0, @definition.parameters['distance']
    assert_equal 7, @definition.parameters['private_default']
    apply(op('native_procedure_update', 'single', { 'distribution' => 'distance', 'distance' => 508 }))
    assert_equal 20.0, @definition.parameters['distance']
  end
  def control_copy
    Sketchup.stub(:version, '27.0.1') do
      AlmaSketchupMCP.desktop_apply(@model, { 'op' => 'entities_copy', 'source_refs' => ['source'],
        'destination' => { 'scope' => 'control', 'ref' => 'A' } }).fetch('result')
    end
  end

  def prepare_control_copy
    apply(op('native_procedure_attach', 'single', {}).merge('procedure_type' => 'follow_me'))
    source = ProcedureEdge.new(903)
    source.set_attribute('AlmaSketchupMCP', 'id', 'source')
    parent = @model
    source.define_singleton_method(:parent) { parent }
    @model.entities << source
    @definition.control_entities.define_singleton_method(:add_copy) do |_sources, transform:|
      copy = ProcedureEdge.new(904)
      self << copy
      [copy]
    end
  end

  def test_desktop_control_copy_checks_output_before_copy_and_keeps_read_access
    prepare_control_copy
    before = @definition.control_entities.dup
    @definition.entities.first.vertices.last.position.x = 7
    assert_match(/preservation.*changed/, assert_raises(RuntimeError) { control_copy }.message)
    @definition.delete_attribute('AlmaSketchupMCP', AlmaSketchupMCP::NATIVE_PROCEDURE_OUTPUT_BASELINE)
    assert_match(/baseline_missing/, assert_raises(RuntimeError) { control_copy }.message)
    @definition.delete_attribute('AlmaSketchupMCP', AlmaSketchupMCP::NATIVE_PROCEDURE_MARKER)
    assert_match(/managed built-in/, assert_raises(RuntimeError) { control_copy }.message)
    assert_equal before, AlmaSketchupMCP.desktop_collection(@model, { 'scope' => 'control', 'ref' => 'A' })
    assert_empty @definition.runs
  end

  def test_desktop_control_copy_refreshes_verified_baseline_and_protects_next_manual_edit
    prepare_control_copy
    @definition.define_singleton_method(:run_procedures) do |mode|
      runs << mode
      self.entities = [ProcedureEdge.new(984, 7)]
    end
    receipt = control_copy
    assert_equal ['904'], receipt['copied_persistent_ids']
    assert_equal 'unchanged', receipt.dig('output_edit_guard', 'status')
    assert_equal [:force], @definition.runs
    apply(op('native_procedure_recompute'))
    @definition.entities.first.vertices.last.position.x = 8
    assert_match(/preservation.*changed/, assert_raises(RuntimeError) { control_copy }.message)
    assert_equal [:force, :force], @definition.runs
  end

  def test_failed_baseline_write_cannot_report_success
    apply
    @definition.stub(:set_attribute, nil) do
      @definition.on_set = ->(definition) { definition.entities = [ProcedureEdge.new(800, 5)] }
      assert_match(/new output baseline/, assert_raises(RuntimeError) { apply(op('native_procedure_update')) }.message)
    end
  end

  def test_output_baseline_is_saved_and_read_only_inspection_never_accepts_changed_geometry
    apply
    key = AlmaSketchupMCP::NATIVE_PROCEDURE_OUTPUT_BASELINE
    baseline = @definition.get_attribute('AlmaSketchupMCP', key)
    assert_match(/\Asha256:[0-9a-f]{64}\z/, baseline)
    assert_equal 'unchanged', AlmaSketchupMCP.native_procedure_snapshot(@definition).dig('output_edit_guard', 'status')
    # Same entity identity, different actual geometry must be detected.
    @definition.entities.first.vertices.last.position.x = 37
    2.times do
      summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
      assert summary['complete'], 'The parameters and geometry remain readable.'
      refute summary['mutable']
      assert_equal 5, summary['parameters']['count']
      assert_equal 'changed', summary.dig('output_edit_guard', 'status')
      refute summary.dig('output_edit_guard', 'regeneration_allowed')
      assert_equal baseline, @definition.get_attribute('AlmaSketchupMCP', key)
    end
  end

  def test_changed_generated_output_rejects_update_and_recompute_before_single_isolation
    apply
    share
    @definition.entities.first.vertices.last.position.x = 37
    parameters = @definition.parameters.dup
    baseline = revision
    [op('native_procedure_update', 'single', { 'count' => 8 }), op('native_procedure_recompute')].each do |operation|
      error = assert_raises(RuntimeError) { apply(operation) }
      assert_match(/output preservation.*changed/, error.message)
      assert_same @definition, @a.definition
      assert_same @definition, @b.definition
      assert_equal parameters, @definition.parameters
      assert_equal 37, @definition.entities.first.length
      assert_empty @definition.runs
      assert_equal baseline, revision
    end
  end

  def test_generated_output_attributes_are_protected_along_with_geometry
    apply
    @definition.entities.first.set_attribute('User', 'custom_finish', 'brushed')
    error = assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
    assert_match(/output preservation.*changed/, error.message)
    assert_equal 'brushed', @definition.entities.first.get_attribute('User', 'custom_finish')
    assert_empty @definition.runs
  end

  def test_follow_me_control_replacement_checks_generated_output_first
    operation = op.merge('procedure_type' => 'follow_me', 'parameters' => {})
    apply(operation)
    @definition.entities.first.vertices.last.position.x = 37
    controls = @definition.control_entities.dup
    edit = { 'op' => 'native_procedure_edit_controls', 'target_id' => 'A', 'instance_policy' => 'single',
      'controls' => { 'path' => [[0, 0, 0], [100, 0, 0]] } }
    error = assert_raises(RuntimeError) { apply(edit) }
    assert_match(/output preservation.*changed/, error.message)
    assert_equal controls, @definition.control_entities
    assert_empty @definition.runs
  end

  def test_pre_guard_builtins_are_readable_but_cannot_regenerate_without_a_trusted_baseline
    @definition.attach_procedure(Sketchup::PROCEDURE_ID_COPY_ALONG, 'distribution' => 'count', 'count' => 4)
    @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_type', 'copy_along')
    summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
    assert summary['complete']
    assert_equal 4, summary['parameters']['count']
    refute summary['mutable']
    assert_equal 'baseline_missing', summary.dig('output_edit_guard', 'status')
    before = revision
    error = assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
    assert_match(/baseline_missing/, error.message)
    assert_equal before, revision
    # An explicit conversion can keep exactly the geometry already present.
    output = @definition.entities.dup
    apply({ 'op' => 'native_procedure_detach', 'target_id' => 'A', 'instance_policy' => 'single', 'retain' => 'output' })
    assert_equal output, @definition.entities
    refute @definition.procedural?
  end

  def test_native_panel_regeneration_is_not_silently_adopted_as_agent_baseline
    apply
    @definition.parameters['count'] = 9
    @definition.entities = [ProcedureEdge.new(7001, 9)]
    summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
    assert_equal 9, summary['parameters']['count']
    assert_equal 'changed', summary.dig('output_edit_guard', 'status')
    error = assert_raises(RuntimeError) { apply(op('native_procedure_update', 'single', { 'count' => 10 })) }
    assert_match(/output preservation/, error.message)
    assert_equal 9, @definition.parameters['count']
    assert_equal 9, @definition.entities.first.length
  end

  def test_unverifiable_output_fingerprint_fails_closed_without_rebaselining
    apply
    original = @definition.get_attribute('AlmaSketchupMCP', AlmaSketchupMCP::NATIVE_PROCEDURE_OUTPUT_BASELINE)
    AlmaSketchupMCP.stub(:native_procedure_entities_digest, ->(*) { raise 'incomplete geometry' }) do
      summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
      assert_equal 'unavailable', summary.dig('output_edit_guard', 'status')
      refute summary['mutable']
      error = assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
      assert_match(/output preservation.*unavailable/, error.message)
    end
    assert_equal original, @definition.get_attribute('AlmaSketchupMCP', AlmaSketchupMCP::NATIVE_PROCEDURE_OUTPUT_BASELINE)
    assert_empty @definition.runs
  end

  def test_unmarked_native_procedures_are_readable_but_not_mutable
    @definition.attach_procedure(Sketchup::PROCEDURE_ID_COPY_ALONG, 'distribution' => 'count', 'count' => 4)
    summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
    refute summary['mutable']
    assert_nil summary['procedure_type']
    assert_equal 4, summary['parameters_native']['count']
    assert_match(/unknown/, assert_raises(RuntimeError) { apply(op('native_procedure_update', 'single', { 'count' => 9 })) }.message)
  end
  def test_failed_registered_callback_aborts_even_when_stale_output_and_requested_parameters_exist
    family_id = 'vendor.example.panel'
    params = { 'bars'=>{ 'type'=>'integer' } }
    @definition.attach_procedure(family_id, 'bars'=>6)
    @definition.set_attribute('AlmaSketchupMCP','native_procedure_type',family_id)
    @definition.set_attribute('AlmaSketchupMCP','native_procedure_version',1)
    @definition.on_set = lambda do |definition|
      AlmaSketchupMCP.observe_native_family_callback(:run,{definition:definition,parameters:definition.parameters},family_id) do
        [{title:'Lattice generator',description:'failed after creating a partial output'}]
      end
    end
    family={'id'=>family_id,'version'=>1,'parameters'=>params}
    op = self.op('native_procedure_update','single',{'bars'=>9}).merge('procedure_type'=>family_id)
    AlmaSketchupMCP.stub(:native_procedure_family_catalog,{family_id=>family}) do
      error=assert_raises(AlmaSketchupMCP::QueueOperationError) { atomic(op) }
      assert_match(/vendor.example.panel.*bars.*9.*partial output/,error.message)
      assert_equal 'not_committed',error.details.fetch('commit_state')
      assert_equal true,error.details.fetch('abort_succeeded')
      assert_equal 'NATIVE_PROCEDURE_GENERATION_FAILED',error.details.fetch('operation_failure_code')
      assert_equal({'bars'=>9},error.details.fetch('native_procedure_error').fetch('parameters'))
      assert_equal 'abort',@model.events.last.first
      assert_equal 6,@definition.parameters.fetch('bars')
      assert_empty AlmaSketchupMCP.instance_variable_get(:@native_procedure_results)
    end
  end

  def test_unmatched_family_version_and_missing_marker_preserve_raw_parameters_and_controls
    family_id = 'vendor.example.panel'
    family = { 'id' => family_id, 'version' => 2, 'parameters' => { 'gap' => { 'type' => 'number', 'unit' => 'cm' } } }
    @definition.attach_procedure(family_id, gap: 2.5)
    AlmaSketchupMCP.stub(:native_procedure_family_catalog, {family_id => family}) do
      [nil, 1].each do |marker_version|
        @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_type', marker_version ? family_id : nil)
        @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_version', marker_version)
        summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
        assert summary['complete']
        refute summary['mutable']
        assert_nil summary['length_units']
        assert_nil summary['parameters']
        assert_nil summary['family']
        assert_equal({ 'gap' => 2.5 }, summary['parameters_native'])
        assert_operator summary['control_summary']['entities'].length, :>, 0
        assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
      end
      @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_version', 2)
      summary = AlmaSketchupMCP.native_procedure_snapshot(@definition)
      assert summary['mutable']
      assert_equal 2.5, summary['parameters']['gap']
      assert_equal 'cm', summary['family']['parameters']['gap']['unit']
      assert_nil summary['length_units']
      assert_equal({ 'gap' => 'cm' }, summary['parameter_units'])
      @definition.parameters = { gap: 'unknown wording' }
      ambiguous = AlmaSketchupMCP.native_procedure_snapshot(@definition)
      refute ambiguous['mutable']
      assert_nil ambiguous['length_units']
      assert_nil ambiguous['parameters']
      assert_equal({ 'gap' => 'unknown wording' }, ambiguous['parameters_native'])
      assert_operator ambiguous['control_summary']['entities'].length, :>, 0
      assert_raises(ArgumentError) { apply(op('native_procedure_update', 'single', { 'gap' => 2.5 }).merge('procedure_type' => family_id)) }
      assert_equal({ gap: 'unknown wording' }, @definition.parameters)
    end
  end

  def test_unmarked_detach_checks_empty_output_and_never_reads_parameter_schema
    @definition.attach_procedure('missing.vendor', {})
    @definition.define_singleton_method(:get_procedure_parameters) { raise 'extension missing' }
    @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_version', 3)
    @definition.entities.clear
    partial = AlmaSketchupMCP.native_procedure_snapshot(@definition)
    refute partial['complete']
    assert_nil partial['length_units']
    assert_match(/extension missing/, partial['parameter_error'])
    assert_operator partial['control_summary']['entities'].length, :>, 0
    assert_equal 0, partial['output_summary']['direct_entity_count']
    detach = { 'op' => 'native_procedure_detach', 'target_id' => 'A', 'instance_policy' => 'single', 'retain' => 'output' }
    assert_match(/output is empty/, assert_raises(RuntimeError) { apply(detach) }.message)
    assert @definition.procedural?
    inputs = @definition.control_entities.dup
    apply(detach.merge('retain' => 'input'))
    refute @definition.procedural?
    assert_equal inputs, @definition.entities
    assert_nil @definition.get_attribute('AlmaSketchupMCP', 'native_procedure_version')
  end

  def test_strict_parameters_reject_unknown_bad_enum_nonfinite_and_empty_patch
    [{ 'distribution' => 'random', 'count' => 5 }, { 'distribution' => 'count', 'count' => 1 },
     { 'distribution' => 'distance', 'distance' => Float::INFINITY }, { 'eval' => 'code' }].each do |parameters|
      assert_raises(RuntimeError) { apply(op('native_procedure_attach', 'single', parameters)) }
    end
    refute @definition.procedural?
    apply
    assert_raises(RuntimeError) { apply(op('native_procedure_update', 'single', {})) }
  end
  def test_single_isolates_shared_root_and_preserves_other_instance
    apply
    share
    apply(op('native_procedure_update', 'single', { 'count' => 9 }))
    refute_same @a.definition, @b.definition
    assert_equal 9, @a.definition.parameters['count']
    assert_equal 5, @b.definition.parameters['count']
    result = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last
    assert_equal ['pid:101', 'pid:102'], result['affected_paths_before']
    assert_equal ['pid:101'], result['affected_paths_after']
  end
  def test_all_updates_shared_definition_and_rejects_locked_other_occurrence
    apply
    share
    apply(op('native_procedure_update', 'all', { 'count' => 7 }))
    assert_same @a.definition, @b.definition
    assert_equal 7, @b.definition.parameters['count']
    @b.locked = true
    assert_match(/locked/, assert_raises(RuntimeError) { apply(op('native_procedure_update', 'all', { 'count' => 9 })) }.message)
    assert_equal 7, @definition.parameters['count']
  end
  def test_nested_single_isolates_ancestors_and_rebinds_changed_child_pid
    apply
    parent = Sketchup::ComponentDefinition.new(2000, 'parent')
    parent.entities = [@a]
    p1, p2 = ProcedureInstance.new(parent, 201, 'P1'), ProcedureInstance.new(parent, 202, 'P2')
    @model.entities.replace([p1, p2])
    operation = op('native_procedure_update', 'single', { 'count' => 9 })
    operation.delete('target_id'); operation['entity_path'] = 'pid:201.101'
    target = apply(operation)
    refute_same p1.definition, p2.definition
    refute_same target.definition, @a.definition
    assert_equal 5, @a.definition.parameters['count']
    assert_equal 9, target.definition.parameters['count']
    result = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last
    assert_equal "pid:201.#{target.persistent_id}", result['entity_path_after']
  end
  def test_live_components_and_generated_descendants_are_rejected
    @definition.live = true
    assert_match(/Live Components/, assert_raises(RuntimeError) { apply }.message)
    @definition.live = false
    parent = Sketchup::ComponentDefinition.new(2000)
    parent.procedure_id = 'native-parent'; parent.entities = [@a]
    @model.entities.replace([ProcedureInstance.new(parent, 201)])
    operation = op; operation.delete('target_id'); operation['entity_path'] = 'pid:201.101'
    assert_match(/generated output/, assert_raises(RuntimeError) { apply(operation) }.message)
  end
  def test_recompute_forces_native_execution_without_replacing_inputs
    apply
    original = @definition.control_entities.first
    apply(op('native_procedure_recompute'))
    assert_equal [:force], @definition.runs
    assert_same original, @definition.control_entities.first
  end
  def test_procedure_input_mutation_aborts_existing_outer_transaction
    apply
    @definition.on_set = ->(definition) { definition.control_entities.first.vertices.last.position.x = 99 }
    error = assert_raises(AlmaSketchupMCP::QueueOperationError) { atomic(op('native_procedure_update', 'single', { 'count' => 8 })) }
    assert_match(/preserved input/, error.cause.message)
    assert_equal 5, @definition.parameters['count']
    assert_equal 1, @definition.control_entities.first.length
    assert_equal %w[start abort], @model.events.map(&:first)
  end
  def test_revision_changes_for_parameters_and_hand_edited_controls_with_same_output
    apply
    output = @definition.entities.first
    before = revision
    @definition.parameters['count'] = 8
    after_parameters = revision
    refute_equal before, after_parameters
    @definition.control_entities.first.vertices.last.position.x = 9
    after_controls = revision
    refute_equal after_parameters, after_controls
    @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_version', 2)
    refute_equal after_controls, revision
    assert_same output, @definition.entities.first
  end
  def test_follow_me_and_solid_tools_have_distinct_closed_parameter_schemas
    operation = op
    operation['procedure_type'], operation['parameters'] = 'follow_me', {}
    apply(operation)
    assert_equal Sketchup::PROCEDURE_ID_FOLLOW_ME, @definition.procedure_id
    assert_raises(RuntimeError) { apply(op('native_procedure_update', 'single', { 'count' => 5 })) }
    setup
    operation = op
    operation['procedure_type'], operation['parameters'] = 'solid_tools', { 'operation' => 'subtract', 'reverse' => true }
    apply(operation)
    apply(op('native_procedure_update', 'single', { 'operation' => 'intersect', 'preserve_target_structure' => false }))
    assert_equal({ 'operation' => 'intersect', 'reverse' => true, 'preserve_target_structure' => false }, @definition.parameters)
  end
  def test_root_pid_reference_and_corners_mode_do_not_require_distribution
    operation = op
    operation.delete('target_id')
    operation['entity_path'], operation['parameters'] = 'pid:101', { 'placement_mode' => 'corners' }
    assert_same @a, apply(operation)
    assert_equal 'corners', @definition.parameters['placement_mode']
  end
  def test_all_rejects_unaddressable_control_only_definition_instances
    apply
    ProcedureInstance.new(@definition, 999)
    error = assert_raises(RuntimeError) { apply(op('native_procedure_update', 'all', { 'count' => 7 })) }
    assert_match(/unplaced or control-only/, error.message)
    assert_equal 5, @definition.parameters['count']
  end
  def test_noncanonical_fields_and_ambiguous_refs_fail_before_attach
    [op.merge('entity_path' => 'pid:101'), op.merge('edit_scope' => 'instance_path'),
     op.merge('instance_policy' => 'make_unique'), op.merge('target_id' => nil, 'entity_path' => 'pid:101/102')].each do |operation|
      assert_raises(RuntimeError) { apply(operation) }
    end
    refute @definition.procedural?
  end
  def test_readback_mismatch_aborts_transaction_and_restores_parameters
    apply
    @definition.on_set = ->(definition) { definition.parameters['count'] = 17 }
    error = assert_raises(AlmaSketchupMCP::QueueOperationError) { atomic(op('native_procedure_update', 'single', { 'count' => 8 })) }
    assert_match(/failed readback/, error.cause.message)
    assert_equal 5, @definition.parameters['count']
    assert_equal %w[start abort], @model.events.map(&:first)
  end
  def test_truncated_control_summary_still_reports_success_and_json_round_trips
    apply
    @definition.control_entities.concat([ProcedureEdge.new(4001), ProcedureEdge.new(4002)])
    summary = AlmaSketchupMCP.native_procedure_snapshot(@definition, limit: 1)
    assert summary['complete']
    assert summary['control_summary']['truncated']
    assert_equal 1, summary['control_summary']['entities'].length
    assert_equal summary, JSON.parse(JSON.generate(summary))
    result = atomic(op('native_procedure_update', 'single', { 'count' => 8 }))
    assert_equal 'committed', result['mutation_receipt']['commit_state']
    assert_equal %w[start commit], @model.events.map(&:first)
  end
  def test_copy_resource_bound_rejects_tiny_spacing_before_attach_or_make_unique
    share
    error = assert_raises(RuntimeError) { apply(op('native_procedure_attach', 'single', { 'distribution' => 'distance', 'distance' => 0.001 })) }
    assert_match(/exceeds 10000/, error.message)
    assert_same @definition, @a.definition
    refute @definition.procedural?
  end
  def test_copy_resource_bound_covers_update_and_manual_length_change_before_recompute
    apply(op('native_procedure_attach', 'single', { 'distribution' => 'distance', 'distance' => 25.4 }))
    assert_raises(RuntimeError) { apply(op('native_procedure_update', 'single', { 'distance' => 0.001 })) }
    assert_equal 1.0, @definition.parameters['distance']
    @definition.control_entities.first.vertices.last.position.x = 20_000
    assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
    assert_empty @definition.runs
  end
  def test_copy_resource_bound_counts_segments_sources_and_corners
    @definition.entities << ProcedureEdge.new(5001)
    assert_raises(RuntimeError) { apply(op('native_procedure_attach', 'single', { 'placement_mode' => 'segments', 'distribution' => 'count', 'count' => 6000 })) }
    source = @definition.entities.find { |entity| entity.is_a?(ProcedureInstance) }
    @definition.entities << ProcedureInstance.new(source.definition, 5002)
    assert_raises(RuntimeError) { apply(op('native_procedure_attach', 'single', { 'distribution' => 'count', 'count' => 6000 })) }
    apply(op('native_procedure_attach', 'single', { 'placement_mode' => 'corners' }))
    estimate = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last['copy_output_estimate']
    assert_equal 6, estimate['maximum_component_copies']
    assert_equal 2, estimate['source_components']
  end
  def test_copy_segment_spacing_bound_includes_both_endpoints_of_every_short_segment
    @definition.entities.concat([ProcedureEdge.new(5001), ProcedureEdge.new(5002)])
    apply(op('native_procedure_attach', 'single', { 'placement_mode' => 'segments', 'distribution' => 'distance', 'distance' => 100 }))
    estimate = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last['copy_output_estimate']
    assert_equal 9, estimate['maximum_component_copies']
  end
  def test_copy_resource_bound_uses_path_transform_but_not_target_transform
    path_definition = Sketchup::ComponentDefinition.new(5000, 'dedicated-path')
    path_definition.entities = [@definition.entities.shift]
    path = ProcedureInstance.new(path_definition, 501)
    @definition.entities << path
    path.transformation.matrix[0] = 10_000
    assert_raises(RuntimeError) { apply(op('native_procedure_attach', 'single', { 'distribution' => 'distance', 'distance' => 25.4 })) }
    path.transformation.matrix[0], path.transformation.matrix[5], path.transformation.matrix[12] = 2, 9, 1_000_000
    @a.transformation.matrix[0] = 100_000
    apply(op('native_procedure_attach', 'single', { 'distribution' => 'distance', 'distance' => 25.4 }))
    estimate = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last['copy_output_estimate']
    assert_equal 50.8, estimate['path_length_mm']
    assert_equal 4, estimate['maximum_component_copies']
  end
  def test_copy_resource_bound_accepts_native_length_coordinates_without_numeric_inheritance
    native_length = Class.new do
      def initialize(value); @value = value; end
      def to_f; @value.to_f; end
    end
    @definition.entities.first.vertices.each do |vertex|
      %i[x y z].each { |axis| vertex.position.public_send("#{axis}=", native_length.new(vertex.position.public_send(axis))) }
    end
    apply(op('native_procedure_attach', 'single', { 'distribution' => 'distance', 'distance' => 25.4 }))
    estimate = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last['copy_output_estimate']
    assert_equal 25.4, estimate['path_length_mm']
    assert_equal 3, estimate['maximum_component_copies']
  end
  def test_zero_gap_uses_measured_source_size_and_blocks_oversized_results
    params = { 'distribution' => 'gap', 'gap' => 0 }
    AlmaSketchupMCP.stub(:minimum_copy_width_mm, 10.0) do
      apply(op('native_procedure_attach', 'single', params))
      assert_equal 0, @definition.parameters['gap']
      result = AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last
      assert_equal 5, result['copy_output_estimate']['maximum_component_copies']
    end
    AlmaSketchupMCP.stub(:minimum_copy_width_mm, 0.0001) do
      assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
    end
  end

  def test_detach_reports_retained_input_and_preserves_shared_sibling
    apply
    share
    apply({ 'op'=>'native_procedure_detach','target_id'=>'A','instance_policy'=>'single','retain'=>'input' })
    refute @a.definition.procedural?
    assert @b.definition.procedural?
    assert_equal 'input', AlmaSketchupMCP.instance_variable_get(:@native_procedure_results).last['retained_geometry']
  end

  def test_unmeasurable_zero_gap_fails_but_inactive_native_zero_gap_is_preserved
    assert_raises(RuntimeError) { apply(op('native_procedure_attach', 'single', { 'distribution' => 'gap', 'gap' => 0 })) }
    apply
    @definition.parameters['gap'] = 0
    apply(op('native_procedure_recompute'))
    assert_equal [:force], @definition.runs
    @definition.parameters['distribution'] = 'gap'
    assert_raises(RuntimeError) { apply(op('native_procedure_recompute')) }
    assert_equal [:force], @definition.runs
  end
  def test_copy_ambiguous_path_and_nonfinite_transformation_fail_closed
    path_definition = Sketchup::ComponentDefinition.new(5000, 'second-path')
    path = ProcedureInstance.new(path_definition, 501)
    @definition.entities << path
    assert_match(/unambiguous/, assert_raises(RuntimeError) { apply }.message)
    @definition.entities.shift
    path.transformation.matrix[0] = Float::INFINITY
    assert_match(/finite affine/, assert_raises(RuntimeError) { apply }.message)
    refute @definition.procedural?
  end
  def test_session_revision_ignores_display_control_order_and_edge_direction
    apply
    make_snapshot = lambda do
      { 'classification_schemas' => [], 'component_definition_summaries' => [
        { 'name' => @definition.name, 'persistent_id' => @definition.persistent_id.to_s,
          'native_procedure' => AlmaSketchupMCP.native_procedure_snapshot(@definition) }
      ] }
    end
    before_snapshot = make_snapshot.call
    before = AlmaSketchupMCP.session_model_revision(@model, before_snapshot)
    @definition.control_entities.first.vertices.reverse!
    @definition.control_entities.reverse!
    after_snapshot = make_snapshot.call
    refute_equal before_snapshot, after_snapshot
    assert_equal before, AlmaSketchupMCP.session_model_revision(@model, after_snapshot)
    @definition.parameters['count'] = 8
    refute_equal before, AlmaSketchupMCP.session_model_revision(@model, make_snapshot.call)
  end
  def generated_instance
    apply
    output_definition = Sketchup::ComponentDefinition.new(6000, 'generated-output')
    output = ProcedureInstance.new(output_definition, 601)
    @definition.entities = [output]
    output.transformation.matrix[0] = 0.9987283046457189
    output.transformation.matrix[1] = -0.050416004398289846
    output.transformation.matrix[4] = 0.05041600439828983
    output.transformation.matrix[5] = 0.9987283046457187
    output
  end
  def test_native_output_rotation_noise_from_observed_cold_reopen_is_revision_stable
    output = generated_instance
    before = revision
    output.transformation.matrix[0] = 0.9987283046457187
    output.transformation.matrix[1] = -0.05041600439828983
    output.transformation.matrix[4] = 0.050416004398289846
    output.transformation.matrix[5] = 0.9987283046457189
    assert_equal before, revision
  end
  def test_native_output_real_rotation_scale_and_even_tiny_translation_changes_are_detected
    output = generated_instance
    original = output.transformation.matrix.dup
    before = revision
    angle = Math.atan2(original[1], original[0]) + 1e-10
    output.transformation.matrix[0], output.transformation.matrix[1] = Math.cos(angle), Math.sin(angle)
    output.transformation.matrix[4], output.transformation.matrix[5] = -Math.sin(angle), Math.cos(angle)
    refute_equal before, revision, 'rotation coefficient above documented precision must be detected'
    output.transformation.matrix = original.dup
    output.transformation.matrix[10] += 1e-10
    refute_equal before, revision, 'scale change above documented precision must be detected'
    output.transformation.matrix = original.dup
    output.transformation.matrix[12] = 1e-16
    refute_equal before, revision, 'translation must retain original exact numeric precision'
  end
  def test_native_output_precision_rule_does_not_apply_to_control_or_root_transforms
    generated_instance
    before = revision
    control = @definition.control_entities.find { |entity| entity.is_a?(ProcedureInstance) }
    control.transformation.matrix[1] = 1e-16
    refute_equal before, revision, 'source control transformation must remain exact'
    control.transformation.matrix[1] = 0
    assert_equal before, revision
    @a.transformation.matrix[1] = 1e-16
    refute_equal before, revision, 'the outer procedural component is not generated output'
    @a.transformation.matrix[1] = 0
    @definition.control_entities.first.vertices.last.position.x += 1
    refute_equal before, revision, 'hand-edited control geometry must still change revision'
  end
  def test_unmarked_procedure_output_keeps_original_transform_precision
    output = generated_instance
    @definition.set_attribute('AlmaSketchupMCP', 'native_procedure_type', nil)
    before = revision
    output.transformation.matrix[0] = 0.9987283046457187
    refute_equal before, revision
  end
  def test_plugin_loads_and_legacy_edit_revision_work_without_any_2027_api
    # A separate process is essential: this test file installs 2027 fakes above.
    # None of their classes, constants or methods may leak into the legacy probe.
    script = <<~'RUBY'
      require 'sketchup.rb'
      Sketchup.define_singleton_method(:version) { ARGV.fetch(0) }
      Sketchup.define_singleton_method(:active_model) { nil }
      class Sketchup::ComponentDefinition
        attr_accessor :name
        attr_reader :entities, :persistent_id
        def initialize; @name, @persistent_id, @entities = 'legacy-definition', 101, []; end
      end
      class LegacyInstance < Sketchup::ComponentInstance
        attr_accessor :name
        attr_reader :definition, :persistent_id
        def initialize(definition); @definition, @persistent_id, @name = definition, 102, 'before'; end
        def get_attribute(_dictionary, key, default = nil); key == 'id' ? 'legacy' : default; end
        def valid?; true; end
      end
      class LegacyModel
        attr_reader :entities
        def initialize(instance); @entities = [instance]; end
        def active_entities; entities; end
      end
      require ARGV.fetch(1)
      raise '2027 constants leaked into legacy process' if Sketchup.const_defined?(:PROCEDURE_ID_COPY_ALONG, false)
      raise '2027 methods leaked into legacy process' if Sketchup::ComponentDefinition.method_defined?(:procedural?)
      bridge = AlmaSketchupMCP
      capabilities = bridge.get_capabilities
      native = capabilities.fetch('native_procedures')
      raise 'old API incorrectly advertised' unless native['api_available'] == false && native['supported_types'] == []
      definition = Sketchup::ComponentDefinition.new
      raise 'legacy definition incorrectly marked procedural' unless bridge.native_procedure_snapshot(definition).nil?
      instance = LegacyInstance.new(definition)
      model = LegacyModel.new(instance)
      before = bridge.model_revision_merkle_graph(model, { 'classification_schemas' => [] })
      bridge.apply_operation(model, 'op' => 'rename', 'id' => 'legacy', 'new_name' => 'after')
      after = bridge.model_revision_merkle_graph(model, { 'classification_schemas' => [] })
      raise 'legacy rename failed' unless instance.name == 'after'
      raise 'legacy revision unavailable' unless before['complete'] && after['complete'] && before['root_digest'] != after['root_digest']
      errors = %w[native_procedure_attach native_procedure_update native_procedure_recompute].map do |name|
        begin
          bridge.apply_operation(model, 'op' => name, 'target_id' => 'legacy', 'instance_policy' => 'single')
          raise 'native operation unexpectedly executed'
        rescue RuntimeError => error
          raise unless error.message.include?('SketchUp 2027 native API required')
          error.message
        end
      end
      puts JSON.generate('version' => Sketchup.version, 'loaded' => true, 'legacy_rename' => instance.name,
                         'legacy_revision_changed' => true, 'native_api_available' => native['api_available'],
                         'native_rejections' => errors.length)
    RUBY
    plugin = File.expand_path('../../sketchup_plugin/alma_sketchup_mcp.rb', __dir__)
    %w[24.0.594 25.0.660 26.2.242 27.0.264].each do |version|
      stdout, stderr, status = Open3.capture3(RbConfig.ruby, '-I', File.join(__dir__, 'support'), '-e', script, version, plugin)
      assert status.success?, "#{version} offline API probe failed: #{stderr}\n#{stdout}"
      result = JSON.parse(stdout)
      assert_equal version, result['version']
      assert_equal false, result['native_api_available']
      assert_equal 'after', result['legacy_rename']
      assert_equal 3, result['native_rejections']
    end
  end
  def test_2027_version_with_missing_required_native_constant_fails_closed
    constant = Sketchup::PROCEDURE_ID_COPY_ALONG
    Sketchup.send(:remove_const, :PROCEDURE_ID_COPY_ALONG)
    Sketchup.stub(:version, '27.0.264') do
      refute AlmaSketchupMCP.native_procedure_capabilities['api_available']
      assert_raises(RuntimeError) { AlmaSketchupMCP.apply_native_procedure(@model, op) }
    end
  ensure
    Sketchup.const_set(:PROCEDURE_ID_COPY_ALONG, constant)
  end
end
