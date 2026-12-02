# frozen_string_literal: true

# Load this file in a single, dedicated 2027 host. The QA coordinator starts
# the appropriate stage with NativeExchangeQA.run(stage, fixture_directory).
require 'json'
require 'fileutils'
require 'digest'

module NativeExchangeQA
  extend self

  def dictionaries(owner, path = [])
    return [] unless owner.respond_to?(:attribute_dictionaries) && owner.attribute_dictionaries

    owner.attribute_dictionaries.flat_map do |dictionary|
      keys = {}
      dictionary.each_pair { |key, value| keys[key.to_s] = value.to_s }
      next_path = path + [dictionary.name]
      [{ path: next_path, fields: keys }] + dictionaries(dictionary, next_path)
    end
  end

  def read_imported_tracking(entities, path = [])
    entities.grep(Sketchup::Drawingelement).flat_map do |entity|
      next [] unless entity.respond_to?(:definition) && entity.definition

      next_path = path + [entity.persistent_id]
      definition = entity.definition
      rows = [entity, definition].flat_map do |owner|
        dictionaries(owner).map { |row| row.merge(owner: owner.typename, occurrence: next_path, definition: definition.name) }
      end
      rows + read_imported_tracking(definition.entities, next_path)
    end
  end

  def trb(model, directory, inputs)
    # Export already produced by the ordinary MCP export_model request.
    source = File.realpath(File.join(inputs, '..', 'desktop', 'native.trb'))
    raise 'Tracking import failed' unless model.import(source, {show_summary: false})
    rows = read_imported_tracking(model.entities)
    # Keep each dictionary attached to its individual owner and occurrence.
    # Preserve the raw dictionaries for importers that flatten the pset path.
    File.write(File.join(directory, 'tracking-dictionaries.json'), JSON.pretty_generate(rows))
    keys = %w[ComponentInstance GUIDDefinition GUIDInstance]
    bindings = rows.filter_map do |row|
      next unless keys.all? { |key| row[:fields].key?(key) }
      row.merge(fields: row[:fields].slice(*keys))
    end
    { input_sha256: Digest::SHA256.file(source).hexdigest, bindings: bindings }
  end

  def usd(model, directory, inputs)
    group = model.entities.add_group
    group.name = 'QA-USD-Source'
    face = group.entities.add_face([0,0,0],[25,0,0],[25,15,0],[0,15,0])
    material = model.materials.add('QA-Tinted-Grid')
    material.texture = File.join(inputs, 'checker.png')
    material.color = Sketchup::Color.new(25, 90, 180)
    face.material = material
    group.set_attribute('ExchangeFixture', 'ProbeId', 'QA-USD-Source')
    levels = { normal: [0,0], roundtrip: [1,0], baked: [0,1] }
    shapes = {
      'ruby_names' => [:feature_level, :texture_level],
      'native_names' => [:FeatureLevel, :TextureLevel]
    }
    shapes.to_h do |name, (feature_key, texture_key)|
      results = levels.to_h do |variant, (feature, texture)|
        variant_dir = File.join(directory,name,variant.to_s)
        FileUtils.mkdir_p(variant_dir)
        file = File.join(variant_dir,'model.usda')
        options = { feature_key => feature, texture_key => texture, show_summary: false }
        ok = model.export(file, options)
        [variant, { accepted: ok, bytes: (File.size(file) if File.file?(file)), options: options }]
      end
      [name, results]
    end
  end

  def tally(entities)
    counts = Hash.new(0)
    entities.each do |entity|
      counts[entity.typename] += 1
      if entity.respond_to?(:definition) && entity.definition
        tally(entity.definition.entities).each { |type, count| counts[type] += count }
      end
    end
    counts
  end

  def cad(model, directory, inputs, format = 'dxf')
    smooth = model.entities.add_group
    smooth.name = 'CAD-QA-Cylinder'
    circle = smooth.entities.add_circle(ORIGIN, Z_AXIS, 12, 24)
    smooth.entities.add_face(circle).pushpull(20)
    # A free line survives the edges-only export without relying on cylinder seams.
    model.entities.add_line([30,0,0], [40,0,0]) if format == 'dwg'
    common = {acad_version: 'acad_2013', faces_flag: true, edges: false, show_summary: false}
    variants = {'polyface' => {ExportPreferPolyfaceMeshOverSubDMesh: true},
                'subd' => {ExportPreferPolyfaceMeshOverSubDMesh: false}}
    if format == 'dwg'
      variants.merge!('faces-and-edges' => {edges: true}, 'edges-only' => {faces_flag: false, edges: true},
                      'acad-2000' => {acad_version: 'acad_2000'})
    end
    exports = variants.to_h do |name, extra|
      file = File.join(directory, "#{name}.#{format}")
      options = common.merge(extra)
      raise "#{format.upcase} export failed for #{name}" unless model.export(file, options) && File.size?(file)
      [name, {options: options, bytes: File.size(file)}]
    end
    curved = File.file?(File.join(inputs, "curved.#{format}")) ? 'curved' : 'torus'
    cases = [
      ['annotations-off', 'annotation', {ImportTextMode: 0, ImportDimensions: 0, ImportHatches: false}],
      ['annotations-native', 'annotation', {ImportTextMode: 3, ImportDimensions: 1, ImportHatches: true}],
      ["#{curved}-coarse", curved, {ImportAdvancedTessellationPreset: 1}],
      ["#{curved}-fine", curved, {ImportAdvancedTessellationPreset: 3}]
    ]
    imports = cases.to_h do |name, source, options|
      file = File.join(directory, "#{name}.#{format}")
      FileUtils.cp(File.join(inputs, "#{source}.#{format}"), file)
      before = model.entities.map(&:persistent_id)
      ok = model.import(file, options.merge(show_summary: false))
      new_roots = model.entities.reject { |entity| before.include?(entity.persistent_id) }
      raise "#{format.upcase} import failed for #{name}" unless ok && !new_roots.empty?
      [name, {options: options, entities: tally(new_roots)}]
    end
    {imports: imports, exports: exports}
  end

  def dwg(model, directory, inputs)
    cad(model, directory, inputs, 'dwg')
  end

  def run(stage, directory, inputs = nil)
    raise 'Use a dedicated SketchUp 2027 model' unless Sketchup.version.to_i == 27
    raise 'Unknown stage' unless %w[trb usd cad dwg].include?(stage)
    root = File.realpath(directory)
    model = Sketchup.active_model
    raise 'Incorrect fixture' unless model.path == File.join(root,'fixture.skp') && model.entities.count.zero?
    inputs = File.realpath(inputs || File.join(File.dirname(root), 'exchange-advanced-2027'))
    marker = File.join(root, stage + '-start.json')
    File.open(marker,'wx') { |file| file.write(JSON.generate(host_pid: Process.pid, input_directory: inputs)) }
    result = public_send(stage, model, root, inputs)
    raise 'Active document changed' unless Sketchup.active_model == model
    result = {host_version: Sketchup.version, host_pid: Process.pid, source_path: model.path}.merge(result)
    File.write(File.join(root, stage == 'trb' ? 'import-tracking.json' : stage + '-samples.json'), JSON.pretty_generate(result))
    result
  end
end
