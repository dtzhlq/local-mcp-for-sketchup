# frozen_string_literal: true

# Explicit in-memory live fixture. Loading this file only defines the fixture.
# create!(Sketchup.active_model) returns a root whose control entities are two
# instances of the same editable window. The model is neither saved nor closed.
require_relative '../../sketchup_plugin/alma_sketchup_mcp/timber_procedures'

module NativeTimberBayFixture
  extend self

  def create!(model, id: 'qa-native-window-bay')
    raise 'SketchUp 2027 must be active' unless model == Sketchup.active_model && defined?(Sketchup::Procedure)
    raise 'Exit component editing before creating fixture' if model.active_path
    model.start_operation('Create native timber window bay fixture', true)
    begin
      root = AlmaSketchupMCP::TimberProcedures.create_window_bay!(model,{'op'=>'native_timber_bay','id'=>id,'name'=>id})
      raise 'Fixture did not retain two shared window inputs' unless inputs(root).values.map(&:definition).uniq.length == 1
      model.commit_operation
      root
    rescue StandardError
      model.abort_operation
      raise
    end
  end

  def inputs(root)
    AlmaSketchupMCP::TimberProcedures.control_windows(root.definition.control_entities)
  end

  def measure(root)
    outputs = root.definition.entities
    windows = inputs(root)
    {
      'root_pid' => root.persistent_id, 'root_params' => root.definition.get_procedure_parameters.transform_keys(&:to_s),
      'windows' => windows.to_h do |role,i|
        visible = outputs.find { |e| e.respond_to?(:name) && e.name == role }
        raise "Missing generated occurrence for #{role}" unless visible && visible.definition == i.definition
        params = i.definition.get_procedure_parameters.transform_keys(&:to_s)
        actual_bars = i.definition.entities.grep(Sketchup::Group).count { |g| g.name.start_with?('棂-') }
        raise "Window #{role} geometry disagrees with its parameters" unless actual_bars == params.fetch('bars')
        [role, { 'control_pid'=>i.persistent_id,'definition_pid'=>i.definition.persistent_id,'bars'=>actual_bars }]
      end,
      'roof_width_mm' => outputs.grep(Sketchup::Group).find { |g| g.name == 'roof_unit' }.bounds.width.to_mm,
      'column_span_mm' => [0,1].map { |i| outputs.grep(Sketchup::Group).find { |g| g.name == "column-#{i}-0" }.bounds.center.x.to_mm }.reduce { |a,b| b-a }
    }
  end

  # Call ONLY after the person has edited the left window and the Agent has
  # adjusted the bay. This observation makes no model changes.
  def verify!(root, baseline, expected_bars:, expected_span_mm:)
    current = measure(root)
    raise 'A local edit must change the bar count' if expected_bars == baseline.dig('windows','left_window','bars')
    raise 'The Agent must change the bay width' if (expected_span_mm-baseline.fetch('column_span_mm')).abs < 0.1
    raise 'Root identity changed' unless current['root_pid'] == baseline['root_pid']
    raise 'Local window override or peer isolation failed' unless current.dig('windows','left_window','bars') == expected_bars &&
      current.dig('windows','right_window') == baseline.dig('windows','right_window')
    raise 'Window controls replaced' unless current.dig('windows','left_window','control_pid') == baseline.dig('windows','left_window','control_pid')
    raise 'Roof and supports did not resize together' unless (current['column_span_mm']-expected_span_mm).abs < 0.1 &&
      (current['roof_width_mm']-expected_span_mm-600).abs < 0.1
    current
  end
end
