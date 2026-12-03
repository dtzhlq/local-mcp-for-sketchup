# frozen_string_literal: true
require 'json'

# Invoke from the dedicated fixture's RubyStartup after its bridge starts.
# The observers measure output or close the specified clean test document.
module DesktopModelingHostQA
  extend self
  def watch(directory)
    root = File.realpath(directory)
    fixture = File.join(root, 'fixture.skp')
    raise 'Wrong document or queue' unless Sketchup.active_model.path == fixture &&
      File.expand_path(AlmaSketchupMCP::STATE_DIR) == File.join(root, 'state')
    UI.start_timer(0.25, true) do
      begin
        if File.exist?(File.join(root, 'observe.request'))
          request = File.join(root, 'observe.request')
          id = File.read(request).strip
          File.delete(request)
          raise 'Unexpected active test model' unless Sketchup.active_model.path == fixture
          item = Sketchup.active_model.entities.find { |e| AlmaSketchupMCP.entity_id(e) == id }
          raise 'Missing test procedure' unless item && item.definition.procedural?
          output = item.definition.entities.map do |e|
            { type: e.typename, id: e.persistent_id, matrix: (e.transformation.to_a if e.respond_to?(:transformation)) }
          end
          result = File.join(root, 'observe.json')
          File.write(result + '.tmp', { object: item.persistent_id, items: output }.to_json)
          File.rename(result + '.tmp', result)
        elsif File.exist?(File.join(root, 'close-second.request'))
          request = File.join(root, 'close-second.request')
          target = File.read(request).strip
          File.delete(request)
          model = Sketchup.active_model
          raise 'Unexpected close target' unless target == File.join(root, 'second.skp') && model.path == target && !model.modified?
          AlmaSketchupMCP.document_state(model)
          key = model.object_id.to_s
          cached = -> { (AlmaSketchupMCP.instance_variable_get(:@document_states) || {}).key?(key) }
          record = { key: key, before: cached.call, closed_path: model.path }
          model.close
          UI.start_timer(1, false) do
            record.merge!(after: cached.call, active: Sketchup.active_model.path)
            File.write(File.join(root, 'close-read.json'), record.to_json)
          end
        end
      rescue StandardError => e
        File.write(File.join(root, 'observer-failed.txt'), e.full_message)
      end
    end
  end
end
