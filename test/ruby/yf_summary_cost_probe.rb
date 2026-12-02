# frozen_string_literal: true
# Called with the original surface recipe's complete procedure hierarchy. Each
# primitive is represented by one face. Native API/mesh traversal time and native
# memory are deliberately excluded. Serialize one definition at a time.
require_relative '../../sketchup_plugin/alma_sketchup_mcp/native_procedure_operations'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/model_revision'
require_relative '../../sketchup_plugin/alma_sketchup_mcp/snapshot'

module Sketchup
  class Edge; end unless const_defined?(:Edge)
  class Group; end unless const_defined?(:Group)
end
module AlmaSketchupMCP
  def self.entity_persistent_id(entity); entity.object_id.to_s; end
end
module YfSummaryCostProbe
  extend self
  def measure(definitions, hall)
    bridge = AlmaSketchupMCP
    profiles = {}
    [:full, :assembly].each do |projection|
      allocated = GC.stat(:total_allocated_objects)
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      bytes = controls = rows = 0
      definitions.each_value do |definition|
        item = projection == :full ? bridge.native_procedure_snapshot(definition) : bridge.assembly_native_procedure_snapshot(definition, catalog:true)
        raise item.fetch('error') if item['error']
        raise 'Lost registered type' unless item.fetch('procedure_type') == definition.get_attribute('AlmaSketchupMCP','native_procedure_type')
        controls += item.dig('control_summary','entities')&.size.to_i
        bytes += JSON.generate(item).bytesize
        rows += 1
      end
      profiles[projection] = { definitions:rows, control_rows:controls, serialized_bytes:bytes, ruby_objects_allocated:GC.stat(:total_allocated_objects)-allocated,
        seconds:(Process.clock_gettime(Process::CLOCK_MONOTONIC)-started).round(3) }
    end
    params = bridge.assembly_native_procedure_snapshot(hall)
    raise params.fetch('error') if params['error']
    raise 'Missing original hall parameters' unless params.fetch('parameters') == hall.get_procedure_parameters
    raise 'Unexpected control materialization' unless params.fetch('control_geometry_included') == false
    raise 'Assembly summaries retained control geometry' unless profiles[:assembly][:control_rows].zero?
    raise 'Full return did not contain measured controls' unless profiles[:full][:control_rows] > 10_000
    raise 'Insufficient reduction in transferred bytes' unless profiles[:full][:serialized_bytes] > 10 * profiles[:assembly][:serialized_bytes]
    profiles
  end
end
