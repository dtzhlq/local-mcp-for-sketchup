# frozen_string_literal: true

require 'minitest/autorun'
require 'tmpdir'
$LOAD_PATH.unshift(File.join(__dir__, 'support'))
require_relative '../../sketchup_plugin/alma_sketchup_mcp'

class ExchangeOptionsTest < Minitest::Test
  def test_ifc_export_selects_options_for_the_host
    %w[26.2.242 27.0.267].each do |version|
      Sketchup.stub(:version, version) do
        assert_equal({ ifc_version: 'IFC 4', tessellated_geometry: false },
          AlmaSketchupMCP.exchange_options({ 'ifc_version' => 'IFC 4', 'tessellated_geometry' => false }, 'site.IFC', :export))
        assert_raises(RuntimeError) { AlmaSketchupMCP.exchange_options({ 'ifc_types' => [] }, 'site.ifc', :export) }
        assert_raises(RuntimeError) { AlmaSketchupMCP.exchange_options({ 'ifc_version' => 'IFC4' }, 'site.ifc', :export) }
        assert_raises(RuntimeError) { AlmaSketchupMCP.exchange_options({ 'selectionset_only' => 'false' }, 'site.ifc', :export) }
      end
    end
    Sketchup.stub(:version, '25.0') do
      assert_equal({ ifc_types: ['IfcColumn'] }, AlmaSketchupMCP.exchange_options({ 'ifc_types' => ['IfcColumn'] }, 'site.ifc', :export))
    end
  end

  def test_both_coplanar_spellings_preserve_false_and_reject_conflicts
    %w[.dwg .DXF].each do |ext|
      legacy = { 'merge_coplaner_faces' => false }.freeze
      assert_equal({ merge_coplanar_faces: false }, AlmaSketchupMCP.exchange_options(legacy, 'wall' + ext, :import))
      assert_equal({ merge_coplanar_faces: false }, AlmaSketchupMCP.exchange_options(legacy.merge('merge_coplanar_faces' => false), 'wall' + ext, :import))
      assert_raises(RuntimeError) { AlmaSketchupMCP.exchange_options(legacy.merge('merge_coplanar_faces' => true), 'wall' + ext, :import) }
      assert_raises(RuntimeError) { AlmaSketchupMCP.exchange_options({ 'faces_flag' => 'false' }, 'wall' + ext, :export) }
    end
  end

  def test_old_host_import_rejects_filters_before_touching_the_model
    Dir.mktmpdir do |dir|
      source = File.join(dir, 'site.ifc')
      File.write(source, '')
      Sketchup.stub(:version, '26.2.242') do
        # No model method is available on this sentinel, including snapshot and transaction calls.
        AlmaSketchupMCP.stub(:active_model_or_new, Object.new) do
          error = assert_raises(AlmaSketchupMCP::QueueGuardError) do
            AlmaSketchupMCP.import_model('path' => source, 'options' => { 'entity_names_filter' => ['Column'] })
          end
          assert_equal 'OPERATION_NOT_ALLOWED', error.code
          assert_equal '26.2.242', error.details['host_version']
          assert_equal 'ifc_import_options', error.details['required_feature']
        end
      end
    end
  end
end
