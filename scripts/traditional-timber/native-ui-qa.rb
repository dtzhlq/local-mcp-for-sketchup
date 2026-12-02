# frozen_string_literal: true
require 'time'
require_relative 'native-window-bay-fixture'

# Load in the dedicated live SketchUp process. Only the native panel and
# Gateway change parameter values; this observer selects and measures objects.
module NativeTimberUIQA
  extend self

  def watch!(folder, expected_pid, root_id = 'qa-native-bay-ui')
    raise 'Wrong process' unless Process.pid == expected_pid
    raise 'UI QA is already observing this process' if @timer
    path = File.realpath(folder)
    ready = JSON.parse(File.read(File.join(path, 'ready.json')))
    fixture = File.join(path, 'fixture.skp')
    model = Sketchup.active_model
    raise 'Wrong QA document' unless model && model.path == fixture && ready['path'] == fixture
    raise 'Wrong QA queue' unless ready['state'] == File.join(path, 'state') && ready['state'] == AlmaSketchupMCP::STATE_DIR
    receipts = File.join(path, 'timber-ui')
    Dir.mkdir(receipts) unless Dir.exist?(receipts)

    @timer = UI.start_timer(0.35, true) do
      cmd = File.join(receipts, 'action')
      next unless File.file?(cmd)
      action = File.read(cmd).strip
      File.delete(cmd)
      begin
        raise 'QA document is no longer active' unless model == Sketchup.active_model && model.path == fixture
        root = model.entities.find { |entity| entity.respond_to?(:get_attribute) && entity.get_attribute('AlmaSketchupMCP', 'id') == root_id }
        raise 'Missing fixture root' unless root
        evidence = { 'action' => action, 'pid' => Process.pid, 'time' => Time.now.utc.iso8601 }
        case action
        when 'baseline', 'after-panel', 'after-gateway'
          raise 'Exit edit context before measuring' if model.active_path
          evidence['measured'] = NativeTimberBayFixture.measure(root)
        when 'select-root'
          raise 'Exit other edit contexts first' if model.active_path
          model.selection.clear
          model.selection.add(root)
          model.active_view.zoom(root)
        when 'open-left'
          raise 'Exit other edit contexts first' if model.active_path
          raise 'Use a dedicated unshared QA bay' unless root.definition.instances.length == 1
          model.active_path = [root]
          left = NativeTimberBayFixture.inputs(root).fetch('left_window')
          model.selection.clear
          model.selection.add(left)
          AlmaSketchupMCP::TimberProcedures.edit_single_window!(model, left)
          evidence['edit_path'] = model.active_path.map(&:persistent_id)
          evidence['selection'] = model.selection.map(&:persistent_id)
          raise 'Entity Info did not retain the chosen window' unless model.selection.to_a == [left]
        when 'close-context'
          raise 'Expected this QA root editing context' unless model.active_path && model.active_path.first == root
          model.active_path = nil
        when 'stop'
          UI.stop_timer(@timer)
          @timer = nil
        else
          raise 'Unknown observation stage'
        end
        file = File.join(receipts, action + '.json')
        File.write(file + '.tmp', JSON.pretty_generate(evidence))
        File.rename(file + '.tmp', file)
      rescue StandardError => error
        File.write(File.join(receipts, 'failed.txt'), action + "\n" + error.full_message)
      end
    end
    File.write(File.join(receipts, 'watch.json'), JSON.generate({pid: Process.pid, model: model.path}))
  end
end
