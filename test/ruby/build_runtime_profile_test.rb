# frozen_string_literal: true
require 'minitest/autorun'
require 'json'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/desktop_2027'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/native_procedure_operations'

module AlmaSketchupMCP
  extend self
  def parse_dsl(code); JSON.parse(code); end
  def active_model_or_new(*); :test_model; end
  def with_atomic_model_transaction(*); yield; end
  def validate_creation_scope!(*); end
  def document_state(*); {}; end
  def persist_document_state(*); end
  def apply_operation(_, op); raise 'operation failed' if op['op'] == 'fail'; end
  def snapshot(*); { 'geometry' => 'unchanged' }; end
  def session_model_revision_report(*); { 'model_revision' => 'test-revision', 'complete' => true }; end
end
source = File.read(File.expand_path('../../sketchup_plugin/alma_sketchup_mcp.rb', __dir__))
method_source = source.split("  def build_model(code, snapshot_detail: true, reviewed_timber_commit: false)\n", 2).fetch(1).split("  def save_model(path, keep_session, snapshot_detail: true)\n", 2).first
AlmaSketchupMCP.module_eval("def build_model(code, snapshot_detail: true, reviewed_timber_commit: false)\n#{method_source}", __FILE__, __LINE__)

class BuildRuntimeProfileTest < Minitest::Test
  def test_profile_keeps_native_operation_order_and_separates_snapshot_cost
    result = AlmaSketchupMCP.build_model(JSON.generate('operations' => [{ 'op' => 'mesh' }, { 'op' => 'component_instance' }]))
    assert_equal 'unchanged', result['geometry']
    assert_equal 'test-revision', result['model_revision']
    profile = result.fetch('runtime_profile')
    assert_equal 'native_monotonic_clock', profile['source']
    assert_equal [0, 1], profile['operations'].map { |row| row['index'] }
    assert_equal %w[mesh component_instance], profile['operations'].map { |row| row['op'] }
    durations = profile['operations'].map { |row| row['elapsed_ms'] } + [profile['snapshot_elapsed_ms'], profile['revision_elapsed_ms']]
    assert durations.all? { |duration| duration.finite? && duration >= 0 }
    assert_operator profile['total_elapsed_ms'], :>=, durations.sum
    assert_equal false, profile['includes_queue_wait']
    assert_equal false, profile['quality_evidence']
    AlmaSketchupMCP.stub(:snapshot, ->(_, include_detail_evidence:) {
      assert_equal false, include_detail_evidence
      { 'geometry' => 'compact' }
    }) do
      compact = AlmaSketchupMCP.build_model(JSON.generate('operations' => []), snapshot_detail: false)
      assert_equal 'compact', compact['geometry']
      assert_equal 'test-revision', compact['model_revision']
    end
  end

  def test_native_receipt_uses_the_snapshot_and_graph_from_the_same_committed_state
    phase=:pending
    calls=[]
    receipt={'commit_state'=>'committed','operation'=>'Alma Build Model'}
    transaction=lambda do |*_,&change|
      precommit=change.call
      phase=:committed
      precommit.merge('mutation_receipt'=>receipt)
    end
    reader=lambda do |_model,**_options|
      calls << phase
      {'geometry'=>phase,'component_definition_summaries'=>phase==:pending ? ['temporary','window'] : ['window']}
    end
    hash_reader=lambda do |_model,observed|
      assert_equal ['window'],observed.fetch('component_definition_summaries')
      assert_equal phase,observed['geometry']
      {'complete'=>true,'model_revision'=>'sealed-native-revision'}
    end
    AlmaSketchupMCP.stub(:with_atomic_model_transaction,transaction) do
      AlmaSketchupMCP.stub(:snapshot,reader) do
        AlmaSketchupMCP.stub(:session_model_revision_report,hash_reader) do
          result=AlmaSketchupMCP.build_model(JSON.generate('operations'=>[{'op'=>'native_procedure_update'}]),snapshot_detail:false)
          assert_equal receipt,result['mutation_receipt']
          assert_equal :committed,result['geometry']
          assert_equal 'sealed-native-revision',result['model_revision']
        end
      end
    end
    assert_equal [:pending,:committed],calls
  end

  def test_reviewed_timber_receipt_projects_only_after_complete_revision
    family = 'alma.timber.yf_dian.hall'
    op = {'op'=>'native_procedure_update','instance_policy'=>'single','entity_path'=>'pid:12',
      'procedure_type'=>family,'parameters'=>{'middle_bay_chi'=>28}}
    raw = {'component_definition_summaries'=>Array.new(300) { |i| {'persistent_id'=>i} },'groups'=>['unselected object']}
    receipt = {'version'=>1,'kind'=>'sketchup_mutation_receipt','commit_state'=>'committed'}
    native = {'complete'=>true,'mutable'=>true,'procedure_type'=>family,'parameters'=>op['parameters'].merge('other'=>17),
      'output_summary'=>{'faces'=>54321},'control_summary'=>{'x'=>2}}
    row = {'operation'=>op['op'],'instance_policy'=>'single','entity_path_before'=>'pid:12','entity_path_after'=>'pid:22',
      'persistent_id_before'=>'12','persistent_id_after'=>'22','affected_paths_before'=>['pid:12','pid:13'],
      'affected_paths_after'=>['pid:22'],'native_procedure'=>native}
    reader = ->(*_) { raw.dup }
    sealed = ->(_model,snapshot) {
      assert_equal raw['component_definition_summaries'],snapshot.fetch('component_definition_summaries')
      assert_equal ['unselected object'],snapshot.fetch('groups')
      {'model_revision'=>'sha256:'+('b'*64),'complete'=>true}
    }
    transaction = ->(*_,&change) { change.call.merge('mutation_receipt'=>receipt) }
    action = ->(*_) { AlmaSketchupMCP.instance_variable_set(:@native_procedure_results,[row]) }
    AlmaSketchupMCP.stub(:snapshot,reader) do
      AlmaSketchupMCP.stub(:session_model_revision_report,sealed) do
        AlmaSketchupMCP.stub(:with_atomic_model_transaction,transaction) do
          AlmaSketchupMCP.stub(:apply_operation,action) do
            code=JSON.generate('operations'=>[op])
            full=AlmaSketchupMCP.build_model(code,snapshot_detail:false)
            compact=AlmaSketchupMCP.build_model(code,snapshot_detail:false,reviewed_timber_commit:true)
            assert_equal raw['component_definition_summaries'],full['component_definition_summaries']
            assert_equal 'reviewed-timber-commit.v1',compact['projection']
            assert_equal full['mutation_receipt'],compact['mutation_receipt']
            assert_equal full['model_revision'],compact['model_revision']
            assert_nil compact['component_definition_summaries']
            assert_equal row.reject { |k,_| k=='native_procedure' },compact['native_procedure_results'].first.reject { |k,_| k=='native_procedure' }
            assert_equal op['parameters'],compact['native_procedure_results'].first.dig('native_procedure','parameters')
            assert_same full,AlmaSketchupMCP.reviewed_timber_commit_snapshot(full,[op,op])
            assert_same full,AlmaSketchupMCP.reviewed_timber_commit_snapshot(full,[op.merge('instance_policy'=>'all')])
            assert_same full,AlmaSketchupMCP.reviewed_timber_commit_snapshot(full,[op.merge('procedure_type'=>'copy_along')])
            incomplete=full.merge('model_revision_complete'=>false,'model_revision_blockers'=>['limit'])
            assert_same incomplete,AlmaSketchupMCP.reviewed_timber_commit_snapshot(incomplete,[op])
            missing_parameter = full.merge('native_procedure_results'=>[row.merge('native_procedure'=>native.merge('parameters'=>{}))])
            assert_same missing_parameter,AlmaSketchupMCP.reviewed_timber_commit_snapshot(missing_parameter,[op])
            assert_nil AlmaSketchupMCP.build_model(code,reviewed_timber_commit:true)['projection']
            attach=op.merge('op'=>'native_procedure_attach','timber_source'=>{'rule_binding'=>{}})
            attached=full.merge('native_procedure_results'=>[row.merge('operation'=>attach['op'])])
            assert_equal compact['projection'],AlmaSketchupMCP.reviewed_timber_commit_snapshot(attached,[attach])['projection']
            assert_same attached,AlmaSketchupMCP.reviewed_timber_commit_snapshot(attached,[attach.reject { |key,_| key=='timber_source' }])
            huge=full.merge('native_procedure_results'=>[row.merge('affected_paths_before'=>Array.new(30_000,'pid:22'))])
            assert_same huge,AlmaSketchupMCP.reviewed_timber_commit_snapshot(huge,[op])
          end
        end
      end
    end
  end

  def test_failed_operation_is_not_returned_as_a_successful_profile
    assert_raises(RuntimeError) { AlmaSketchupMCP.build_model(JSON.generate('operations' => [{ 'op' => 'fail' }])) }
  end
end
