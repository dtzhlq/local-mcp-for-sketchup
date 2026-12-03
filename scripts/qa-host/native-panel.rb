# frozen_string_literal: true
# Copy to a dedicated test directory as start.rb. See qa-host/README.md.
require 'json'

module ProcedurePanelHostQA
  extend self

  def measure(instance)
    definition = instance.definition
    face = definition.entities.grep(Sketchup::Face).fetch(0)
    box = face.bounds
    { pid: instance.persistent_id.to_s, width_mm: (box.max.x-box.min.x).to_mm, depth_mm: (box.max.y-box.min.y).to_mm,
      faces: definition.entities.grep(Sketchup::Face).size,
      raw: definition.get_procedure_parameters }
  end

  # The test extension registers this family with SketchUp only. No MCP family marker.
  class Uncatalogued < Sketchup::Procedure
    ID = 'qa.unregistered.plate'
    def initialize
      super(id: ID, description: 'Uncatalogued test plate', version: 1)
    end
    def declare_params_and_ui(_args)
      { opaque_value: { widgetType: 'text', valueType: 'int', label: 'Opaque value' } }.to_json
    end
    def validate(args)
      args.fetch(:parameters).transform_keys(&:to_s)['opaque_value'].to_i.positive?
    end
    def run(args)
      return false unless validate(args)
      span = args.fetch(:parameters).transform_keys(&:to_s).fetch('opaque_value').to_f
      out = args.fetch(:definition).entities
      out.clear!
      !!out.add_face([0,0,0], [span,0,0], [span,span,0], [0,span,0])
    end
  end

  def start(folder)
    config = JSON.parse(File.read(File.join(folder, 'setup.json')))
    fixture = File.join(folder, 'fixture.skp')
    state = File.join(folder, 'state')
    File.write(File.join(folder,'startup.json'), {pid:Process.pid,version:Sketchup.version}.to_json)
    timer = nil
    timer = UI.start_timer(0.3, true) do
      next unless Sketchup.active_model&.path == fixture
      UI.stop_timer(timer)
      begin
        m = Sketchup.active_model
        raise 'Expected empty dedicated 2027 sample' unless Sketchup.version.start_with?('27.') && m.entities.length.zero?
        raise 'A previous sample already ran here' if File.exist?(File.join(folder,'ready.json'))
        ENV['ALMA_SKETCHUP_STATE_DIR'] = state
        AlmaSketchupMCP.stop if defined?(AlmaSketchupMCP)
        require File.realpath(config.fetch('plugin'))
        AlmaSketchupMCP.start
        raise 'Wrong queue' unless File.expand_path(AlmaSketchupMCP::STATE_DIR) == state
        require File.realpath(config.fetch('square'))
        raise 'Missing native registration' unless Sketchup.register_procedure(Uncatalogued.new)
        m.start_operation('Prepare native parameter panel sample', true)
        begin
          known = m.definitions.add('External square')
          known.entities.add_line([0,0,0], [1,0,0])
          known.attach_procedure(ExampleGeometry::Square::ID, { side_cm: 20.0 })
          known.set_attribute('AlmaSketchupMCP','native_procedure_type',ExampleGeometry::Square::ID)
          known.set_attribute('AlmaSketchupMCP','native_procedure_version',1)
          external = m.entities.add_instance(known, IDENTITY)
          external.set_attribute('AlmaSketchupMCP','id','qa-external-square')
          external.name = 'External square - edit Side (cm)'
          unknown = m.definitions.add('Opaque plate')
          unknown.entities.add_line([0,0,0], [2,0,0])
          unknown.attach_procedure(Uncatalogued::ID, { opaque_value: 3 })
          opaque = m.entities.add_instance(unknown, Geom::Transformation.translation([20,0,0]))
          opaque.set_attribute('AlmaSketchupMCP','id','qa-uncatalogued')
          opaque.name = 'Uncatalogued plate'
          m.commit_operation
        rescue StandardError
          m.abort_operation
          raise
        end
        m.selection.clear
        m.selection.add(external)
        m.active_view.zoom_extents
        baseline = measure(external)
        raise "Incorrect initial square #{baseline.inspect}" unless (baseline[:width_mm]-200).abs < 0.01 && (baseline[:depth_mm]-200).abs < 0.01
        ready = {pid:Process.pid, version:Sketchup.version, path:fixture, state:state,
                 known:baseline, unknown:measure(opaque)}
        File.write(File.join(folder,'ready.json'), JSON.pretty_generate(ready))
        watch = nil
        watch = UI.start_timer(0.4,true) do
          next unless Sketchup.active_model.equal?(m) && m.path == fixture && external.valid?
          current = measure(external)
          next unless (current[:width_mm]-350).abs < 0.01 && (current[:depth_mm]-350).abs < 0.01
          UI.stop_timer(watch)
          File.write(File.join(folder,'panel-change.json'),JSON.pretty_generate({pid:Process.pid,known:current,unknown:measure(opaque)}))
        end
      rescue StandardError => e
        File.write(File.join(folder,'failed.txt'),e.full_message)
      end
    end
  end
end

ProcedurePanelHostQA.start(File.realpath(File.dirname(__FILE__)))
