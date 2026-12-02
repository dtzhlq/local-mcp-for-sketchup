# frozen_string_literal: true
require 'minitest/autorun'
require 'json'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/native_procedure_registry'

module Sketchup
  class Face; end
  class Procedure
    attr_reader :id
    def initialize(id:, description:, version:)
      @id = id
    end
  end
  def self.register_procedure(procedure)
    (@registered ||= []) << procedure
    true
  end
  def self.registered
    @registered ||= []
  end
end

class NativeProcedureRegistryTest < Minitest::Test
  def setup
    AlmaSketchupMCP.instance_variable_set(:@native_procedure_family_registry, nil)
    Sketchup.registered.clear
    @id = 'vendor.example.panel'
    @base = { id: @id, version: 1, name: 'Panel', description: 'Parametric panel',
              control_geometry: 'No controls', procedure: Sketchup::Procedure.new(id: @id, description: 'Panel', version: 1) }
  end

  def register(parameters, **overrides)
    AlmaSketchupMCP.register_native_procedure_family(**@base.merge(overrides), parameters: parameters)
  end

  def test_malformed_declarations_never_reach_host_registration
    [
      { type: 'length' }, { type: 'number', required: 1 }, { type: 'number', default: '3' },
      { type: 'integer', maximum: 1.5 }, { type: 'number', minimum: Float::NAN },
      { type: 'number', minimum: 5, maximum: 2 }, { type: 'boolean', minimum: false },
      { type: 'number', enum: [] }, { type: 'integer', enum: [1, true] },
      { type: 'number', enum: [1.0, 1] }, { type: 'number', enum: [2, 5], maximum: 4 },
      { type: 'string', enum: ['oak'], default: 'ash' }, { type: 'number', maximum: 4, default: 5 },
      { type: 'integer', default: 2**53 }, { type: 'number', unit: "cm\nmm" },
      { type: 'string', unit: 'mm' }, { type: 'number', unit: ' ' }, { type: 'boolean', label: [] },
      { type: 'number', description: ' ' }, { type: 'number', units: 'cm' },
      { 'type' => 'number', type: 'string' }
    ].each do |spec|
      assert_raises(ArgumentError, spec.inspect) { register({ size: spec }) }
    end
    [{ '1size' => { type: 'integer' } }, { size: { type: 'number' }, 'size' => { type: 'integer' } }].each do |parameters|
      assert_raises(ArgumentError) { register(parameters) }
    end
    [{ name: [] }, { description: ' ' }, { version: 0 }, { control_geometry: '' }].each do |overrides|
      assert_raises(ArgumentError) { register({}, **overrides) }
    end
    assert_empty Sketchup.registered
    assert_empty AlmaSketchupMCP.native_procedure_family_catalog
  end

  def test_valid_fields_round_trip_and_preserve_unspecified_units
    enum = [10, 20.5]
    fields = { ratio: { type: 'number', enum: enum, default: 10 }, spacing: { type: 'number', unit: 'cm', required: true },
               visible: { type: 'boolean', default: false }, finish: { type: 'string', default: '' } }
    assert_equal @id, register(fields)
    assert_equal [@base[:procedure]], Sketchup.registered
    enum.clear
    family = AlmaSketchupMCP.native_procedure_family_catalog.fetch(@id)
    assert_equal [10, 20.5], family['parameters']['ratio']['enum']
    assert_nil family['parameters']['ratio']['unit']
    assert_equal 'cm', family['parameters']['spacing']['unit']
    assert_equal 'Panel', family['name']
    assert_equal family, JSON.parse(JSON.generate(family))
    assert_raises(FrozenError) { family['parameters']['ratio']['enum'] << 55 }
    assert_raises(ArgumentError) { AlmaSketchupMCP.validate_native_family_parameters(@id, {}, complete: true) }
    values = { 'ratio' => 10.0, 'spacing' => 12.5, 'visible' => false, 'finish' => '' }
    assert_equal values, AlmaSketchupMCP.validate_native_family_parameters(@id, values, complete: true)
    assert_raises(ArgumentError) { AlmaSketchupMCP.validate_native_family_parameters(@id, 'ratio' => 15) }
    assert_raises(ArgumentError) { register({}) }
    assert_equal 1, Sketchup.registered.size
  end

  def test_face_free_timber_output_rejects_nominal_callback_success_and_a_new_run_clears_the_error
    family='alma.timber.generic.joinery_panel'
    definition=Struct.new(:name,:entities).new('window-B',[Object.new])
    def definition.procedural?; true; end
    callback=-> { AlmaSketchupMCP.observe_native_family_callback(:run,{definition:definition,parameters:{bars:9}},family) { true } }
    AlmaSketchupMCP.stub(:native_procedure_family_catalog,{family=>{}}) do
      error=assert_raises(RuntimeError) { AlmaSketchupMCP.checked_native_generation(definition,family) { callback.call } }
      assert_match(/window-B.*bars.*9.*no modeled faces/,error.message)
      definition.entities=[Sketchup::Face.new]
      assert AlmaSketchupMCP.checked_native_generation(definition,family) { callback.call }
      refute definition.instance_variable_defined?(:@alma_last_generation_error)
    end
  end

  def test_checked_generation_demands_a_fresh_callback_acknowledgment
    definition=Struct.new(:name,:entities,:reran).new('panel',[:old_output],false)
    def definition.procedural?; true; end
    def definition.run_procedures(mode); self.reran=(mode==:force); nil; end
    register({})
    error=assert_raises(RuntimeError) { AlmaSketchupMCP.checked_native_generation(definition,@id) { nil } }
    assert definition.reran
    assert_match(/Missing successful callback/,error.message)
  end

  def test_independent_example_registers_and_generates_local_geometry_from_centimetres
    load File.expand_path('../../examples/native-procedures/external_square.rb', __dir__)
    procedure = Sketchup.registered.fetch(0)
    assert_equal [procedure.id], AlmaSketchupMCP.native_procedure_family_catalog.keys
    ui = JSON.parse(procedure.declare_params_and_ui({}))
    assert_equal ['side_cm'], ui.keys
    assert_equal 'Side (cm)', ui['side_cm']['label']
    output = Class.new(Array) do
      alias clear! clear
      def add_face(*points); self << points; end
    end.new
    definition = Struct.new(:entities).new(output)
    assert procedure.run(definition: definition, parameters: {side_cm: 2.54})
    assert_equal [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], output.first
    refute procedure.run(definition: definition, parameters: {side_cm: -1})
    assert_equal 1, output.size
  end
end
