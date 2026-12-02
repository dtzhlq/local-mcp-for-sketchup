# frozen_string_literal: true
require 'minitest/autorun'
$LOAD_PATH.unshift(File.join(__dir__, 'support'))
require_relative '../../sketchup_plugin/alma_sketchup_mcp'
module AlmaSketchupMCP
  def self.document_state(*); {}; end
  def self.classification_schema_catalog(*); []; end
  def self.snapshot_warnings(*); []; end
  def self.snapshot_scenes(*); []; end
  def self.native_section_planes_snapshot(*); []; end
  def self.native_appearance_snapshot(*); { 'native' => true }; end
  def self.image_references_snapshot(*); []; end
  def self.merge_bounds_hashes(*); nil; end
  def self.selection_snapshot(*); []; end
  def self.warning_summary(*); {}; end
  def self.snapshot_view_state(*); {}; end
  def self.geometry_occurrences(*); []; end
  def self.active_model_or_new(*); raise 'stub required'; end
  def self.model_path(*); '/independent-test.skp'; end
end

class RevisionSnapshotCostTest < Minitest::Test
  def test_committed_readback_encodes_only_the_snapshot_arrays_shared_by_adoption
    summaries = [{'name' => 'same definition'}]
    schemas = []
    snapshot = {'component_definition_summaries' => summaries, 'classification_schemas' => schemas,
                'component_definitions' => ['house'], 'native_procedures' => [{'type' => 'hall'}]}
    info = snapshot.dup
    info['component_definitions'] = snapshot['component_definitions'].dup
    report = {'snapshot' => snapshot, 'model_info' => info, 'component_definition_summaries' => summaries,
              'classification_schemas' => schemas, 'model_revision' => 'unchanged', 'entities' => [], 'recursive_index' => []}
    expected = Marshal.load(Marshal.dump(report))
    encoded = AlmaSketchupMCP.encode_committed_assembly_catalogs(report)
    refs = encoded.delete('assembly_catalog_refs')
    assert_equal 1, refs['version']
    assert_equal %w[component_definition_summaries classification_schemas], refs['report']
    refute_includes refs['model_info'], 'component_definitions', 'a separately supplied catalog stays in the response'
    assert_same snapshot, encoded['snapshot']
    refs['report'].each { |key| encoded[key] = snapshot.fetch(key) }
    refs['model_info'].each { |key| encoded['model_info'][key] = snapshot.fetch(key) }
    assert_equal expected, encoded
  end

  Model = Struct.new(:entities, :definitions, :layers, :materials) do
    def start_operation(*); raise 'Read-only fixture attempted a write'; end
    def modified?; true; end
  end
  Definition = Struct.new(:name, :persistent_id, :entities)

  def observe_merkle_reads(model)
    bridge = AlmaSketchupMCP
    original = bridge.method(:model_revision_merkle_graph)
    reads = []
    counter = lambda do |*args, **kwargs|
      reads << args.first
      original.call(*args, **kwargs)
    end
    bridge.stub(:reconcile_queue_active_model, model) do
      guard = bridge.get_session_state
      bridge.stub(:model_revision_merkle_graph, counter) { yield guard, reads }
    end
  end

  def guarded_assembly_read(guard)
    AlmaSketchupMCP.dispatch('adopt_open_model', {
      'read_only' => true, 'assembly_projection' => true, '_session_guard' => guard
    })
  end

  def test_guarded_assembly_read_hashes_once_and_detects_a_subsequent_change
    definition = Definition.new('Original', 21, [])
    model = Model.new([], [definition], [], [])
    native_summary = { 'procedure_type' => 'example.test', 'parameters' => { 'count' => 3 } }
    bridge = AlmaSketchupMCP
    bridge.stub(:assembly_native_procedure_snapshot, native_summary) do
      observe_merkle_reads(model) do |guard, reads|
        report = guarded_assembly_read(guard)
        assert_equal guard.fetch('model_revision'), report.fetch('model_revision')
        assert_equal guard.fetch('model_geometry_digest'), report.fetch('model_geometry_digest')
        # This display-only field is absent when the handshake calculates its revision.
        assert_equal native_summary, report.fetch('component_definition_summaries').first.fetch('native_procedure')
        assert_equal [model], reads
        definition.name = 'Changed in SketchUp'
        error = assert_raises(AlmaSketchupMCP::QueueGuardError) { guarded_assembly_read(guard) }
        assert_equal 'HANDSHAKE_MODEL_REVISION_MISMATCH', error.code
        assert_equal [model, model], reads
      end
    end
  end

  def test_wrong_document_fails_before_guarded_assembly_read
    model = Model.new([], [], [], [])
    observe_merkle_reads(model) do |guard, reads|
      error = assert_raises(AlmaSketchupMCP::QueueGuardError) do
        guarded_assembly_read(guard.merge('document_id' => 'different-document'))
      end
      assert_equal 'HANDSHAKE_DOCUMENT_MISMATCH', error.code
      assert_empty reads
    end
  end

  def test_model_info_keeps_all_returned_fields_without_collecting_discarded_detail
    model = Model.new([], [], [], [])
    calls = []
    AlmaSketchupMCP.stub(:native_geometry_resource_totals, ->(*) { calls << :resources; { 'faces' => 123 } }) do
      AlmaSketchupMCP.stub(:geometry_occurrences, ->(*) { calls << :geometry; [{ 'measured' => true }] }) do
        expected = AlmaSketchupMCP.model_info_payload(model, AlmaSketchupMCP.snapshot(model))
        assert_equal [:resources, :geometry], calls
        calls.clear
        AlmaSketchupMCP.stub(:active_model_or_new, model) do
          assert_equal expected, AlmaSketchupMCP.get_model_info
        end
        assert_empty calls
      end
    end
  end
  def test_large_hall_catalog_and_individual_procedure_readback
    bridge = AlmaSketchupMCP
    defs = (1..(bridge::DETAILED_PROCEDURE_CATALOG_LIMIT + 1)).map { |i| Definition.new("member-#{i}", i, []) }
    model = Model.new([], defs, [], [])
    reference = { 'procedure_type' => 'alma.timber.yf_dian.member.column', 'projection' => 'registered_family_reference' }
    full_reads = []
    detail = lambda do |definition|
      full_reads << definition.persistent_id
      { 'parameters_native' => { 'width' => definition.persistent_id }, 'control_geometry' => { 'edges' => [] } }
    end
    bridge.stub(:native_procedure_snapshot, detail) do
      bridge.stub(:assembly_native_procedure_snapshot, reference) do
        catalog = bridge.snapshot(model, include_detail_evidence: false)
        assert_empty full_reads
        assert_equal defs.size, catalog.fetch('native_procedures').size
        assert_equal 'registered_family_reference', catalog.fetch('native_procedures').first.fetch('projection')
      end
      bridge.stub(:native_procedure_capabilities, { 'api_available' => true }) do
        result = bridge.desktop_readback(model, { 'procedure_definition_ids' => %w[18 2] })
        assert_equal [18, 2], full_reads
        assert_equal [18, 2], result.fetch('procedure_definitions').map { |row| row.dig('native_procedure','parameters_native','width') }
        assert_raises(RuntimeError) { bridge.desktop_readback(model, { 'procedure_definition_ids' => ['999999'] }) }
        assert_raises(RuntimeError) { bridge.desktop_readback(model, { 'procedure_definition_ids' => ['18','18'] }) }
      end
    end
  end

  def test_revision_omits_only_derived_costs_and_keeps_identical_hash
    model = Model.new([], [], [], [])
    calls = []
    AlmaSketchupMCP.stub(:native_geometry_resource_totals, ->(*) { calls << :resources; { 'faces' => 123 } }) do
      AlmaSketchupMCP.stub(:geometry_occurrences, ->(*) { calls << :geometry; [{ 'measured' => true }] }) do
        full = AlmaSketchupMCP.snapshot(model)
        assert_equal [:resources, :geometry], calls
        calls.clear
        lean = AlmaSketchupMCP.snapshot(model, include_detail_evidence: false)
        assert_empty calls
        assert_equal full.reject { |k, _| %w[resource_totals geometry_occurrences].include?(k) }, lean.reject { |k, _| %w[resource_totals geometry_occurrences].include?(k) }
        graph = { 'root_digest' => 'actual-native-entity-hash', 'logical_occurrences' => 1, 'unique_entities' => 1, 'reachable_definitions' => 0, 'complete' => true, 'blockers' => [] }
        AlmaSketchupMCP.stub(:model_revision_merkle_graph, graph) do
          expected = AlmaSketchupMCP.session_model_revision_report(model, full)
          assert_equal expected, AlmaSketchupMCP.session_model_revision_report(model)
          assert_empty calls
          graph['root_digest'] = 'changed-native-geometry'
          refute_equal expected['model_revision'], AlmaSketchupMCP.session_model_revision_report(model)['model_revision']
        end
      end
    end
  end
end
