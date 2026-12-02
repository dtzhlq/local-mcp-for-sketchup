# frozen_string_literal: true

require 'json'
require 'digest'

module LegacyHostFixture
  extend self

  def same_path?(a, b)
    !a.to_s.empty? && File.identical?(a, b)
  rescue SystemCallError
    false
  end

  def write(dir, name, value)
    dest = File.join(dir, name)
    File.open(dest + '.tmp', 'w') { |f| f.write(JSON.pretty_generate(value)) }
    File.rename(dest + '.tmp', dest)
  end

  def run(dir)
    fixture = File.join(dir, 'fixture.skp')
    state = File.join(dir, 'state')
    write(dir, 'startup.json', { version: Sketchup.version, pid: Process.pid })
    # Only discard the scratch file for which this invocation holds the PID and nonce.
    quit_request = File.join(dir, 'quit.json')
    token = ENV.fetch('SKETCHUP_QA_NONCE')
    close_timer = nil
    close_timer = UI.start_timer(0.4, true) do
      next unless File.file?(quit_request)
      UI.stop_timer(close_timer)
      begin
        request = JSON.parse(File.read(quit_request, encoding:'bom|utf-8'))
        raise 'Foreign close request' unless request['nonce'] == token && request['pid'] == Process.pid
        model = Sketchup.active_model
        raise 'Active document is outside this test' unless model && same_path?(model.path, fixture)
        model.close(true)
        UI.start_timer(0.3, false) do
          blank = Sketchup.active_model
          if blank.nil? || (blank.path.to_s.empty? && !blank.modified?)
            Sketchup.quit
          else
            write(dir, 'close-error.json', { error: 'New active document has user data' })
          end
        end
      rescue => error
        write(dir, 'close-error.json', { error: error.full_message })
      end
    end
    timer = nil
    timer = UI.start_timer(0.3, true) do
      model = Sketchup.active_model
      next unless model && same_path?(model.path, fixture)
      UI.stop_timer(timer)
      begin
        raise '2026 Windows SketchUp is required' unless Sketchup.platform == :platform_win && Sketchup.version.to_i == 26
        raise 'Only an empty scratch document may be edited' unless model.entities.length.zero? && !model.modified?
        raise 'Queue mismatch' unless same_path?(ENV.fetch('ALMA_SKETCHUP_STATE_DIR'), state)
        root = File.realpath(File.join(dir, 'rbz'))
        AlmaSketchupMCP.stop if defined?(AlmaSketchupMCP) && AlmaSketchupMCP.respond_to?(:stop)
        require File.join(root, 'alma_sketchup_mcp.rb')
        AlmaSketchupMCP.start
        raise 'Plugin used another queue' unless same_path?(AlmaSketchupMCP::STATE_DIR, state)
        sources = %i[build_model desktop_require! native_procedure_capabilities session_model_revision_report].to_h do |name|
          file = File.realpath(AlmaSketchupMCP.method(name).source_location.first)
          raise "Unexpected Ruby source for #{name}" unless file.downcase.start_with?(root.downcase + '/')
          [name, { source: file, sha256: Digest::SHA256.file(file).hexdigest }]
        end
        events = File.join(dir, 'entity-events.jsonl')
        obs = Class.new(Sketchup::EntitiesObserver) do
          define_method(:onElementAdded) do |_entities, entity|
            next unless entity.valid?
            File.open(events, 'a') { |f| f.puts({ type:entity.typename, pid:entity.persistent_id.to_s }.to_json) }
          end
        end.new
        @observer = obs
        model.entities.add_observer(obs)
        write(dir, 'ready.json', { version:Sketchup.version, platform:Sketchup.platform, pid:Process.pid,
          fixture:model.path, state:AlmaSketchupMCP::STATE_DIR, nonce:token, method_sources:sources,
          procedure_api:!!defined?(Sketchup::Procedure), hatch_api:model.respond_to?(:hatch_patterns) })
      rescue => error
        write(dir, 'error.json', { error: error.full_message })
      end
    end
  end
end

LegacyHostFixture.run(File.realpath(File.dirname(__FILE__)))
