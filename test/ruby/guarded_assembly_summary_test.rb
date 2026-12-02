# frozen_string_literal: true
require 'minitest/autorun'
$LOAD_PATH.unshift(File.join(__dir__, 'support'))
require_relative '../../sketchup_plugin/alma_sketchup_mcp'
class GuardedSummaryTest < Minitest::Test
  def call_guarded(params,guard,revision,complete:true)
    observed=[]
    answer=nil
    validation=lambda do |_method,_params,before|
      observed << before
      raise 'document mismatch' unless before.fetch('document_id')=='active'
      raise 'stale guard before mutation' if before['model_revision'] && before['model_revision']!=revision
    end
    report={'model_revision_complete'=>complete,'model_revision'=>revision}
    AlmaSketchupMCP.stub(:reconcile_queue_active_model,Object.new) do
      AlmaSketchupMCP.stub(:assert_transport_guard!,validation) do
        AlmaSketchupMCP.stub(:adopt_open_model,report) do
          answer=AlmaSketchupMCP.dispatch('adopt_open_model',params.merge('_session_guard'=>guard))
        end
      end
    end
    [observed.first,answer]
  end
  def test_one_revision_for_native_read
    guard={'model_revision'=>'r1','document_id'=>'active'}
    params={'read_only'=>true,'assembly_projection'=>true}
    before,answer=call_guarded(params,guard,'r1')
    assert_equal({'document_id'=>'active'},before)
    assert_equal 'r1',answer['model_revision']
    assert_equal 'r1',guard['model_revision']
    assert_raises(AlmaSketchupMCP::QueueGuardError){call_guarded(params,guard,'r2')}
    assert_raises(AlmaSketchupMCP::QueueGuardError){call_guarded(params,guard,'r1',complete:false)}
    assert_raises(RuntimeError){call_guarded(params,guard.merge('document_id'=>'other'),'r1')}
    assert_raises(RuntimeError){call_guarded(params.merge('read_only'=>false),guard,'r2')}
    assert_raises(RuntimeError){call_guarded(params.merge('assembly_projection'=>false),guard,'r2')}
  end
  class SnapshotHost
    include AlmaSketchupMCP

    attr_reader :snapshots, :revisions
    def initialize
      @snapshots = []
      @revisions = 0
    end

    def parse_dsl(operation); {'operations' => [operation]}; end
    def active_model_or_new(_); self; end
    def with_atomic_model_transaction(*); yield.merge('mutation_receipt' => {'commit_state' => 'committed'}); end
    def validate_creation_scope!(*); end
    def document_state(_); {}; end
    def apply_operation(*); end
    def persist_document_state(*); end

    def snapshot(_, include_detail_evidence:, native_detail: :full)
      @snapshots << [include_detail_evidence, native_detail]
      {'totals' => {}}
    end

    def session_model_revision_report(*)
      @revisions += 1
      {'model_revision' => 'current-revision', 'complete' => true}
    end
  end

  def test_compact_receipt_for_existing_timber_and_ordinary_full_readback
    legacy = {'op' => 'native_procedure_attach', 'procedure_type' => 'alma.timber.yf_dian.hall', 'timber_source' => {}}
    edit = {'op' => 'native_procedure_update', 'procedure_type' => 'alma.timber.yf_dian.hall'}
    built_in = {'op' => 'native_procedure_attach', 'procedure_type' => 'builtin'}
    [[legacy, false, :assembly], [edit, false, :assembly], [legacy, true, :full], [built_in, false, :full]].each do |operation, detail, expected|
      host = SnapshotHost.new
      result = host.build_model(operation, snapshot_detail: detail)
      assert_equal [[detail, expected], [detail, expected]], host.snapshots
      assert_equal 1, host.revisions
      assert_equal true, result['model_revision_complete']
      assert_equal 'committed', result.fetch('mutation_receipt').fetch('commit_state')
    end
  end
end
