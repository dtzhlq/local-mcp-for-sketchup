# frozen_string_literal: true

require 'json'

module AlmaSketchupMCP
  extend self

  FAMILY_PARAMETER_FIELDS = %w[type label description required default unit minimum maximum enum].freeze
  FAMILY_PARAMETER_TYPES = %w[number integer boolean string].freeze
  FAMILY_MAX_SAFE_INTEGER = 9_007_199_254_740_991

  def native_family_string?(value)
    value.is_a?(String) && value.valid_encoding? && value.encode(Encoding::UTF_8).valid_encoding?
  rescue EncodingError
    false
  end

  def native_family_text?(value, multiline: false)
    return false unless native_family_string?(value)
    text = value.encode(Encoding::UTF_8)
    !text.strip.empty? && !(multiline ? text.delete("\r\n\t") : text).match?(/[[:cntrl:]]/)
  end

  def native_family_object(value, context)
    raise ArgumentError, "expected #{context} object" unless value.is_a?(Hash)

    value.each_with_object({}) do |(raw, entry), result|
      raise ArgumentError, "invalid #{context} key" unless raw.is_a?(String) || raw.is_a?(Symbol)
      key = raw.to_s
      raise ArgumentError, "duplicate #{context} key #{key}" if result.key?(key)
      result[key] = entry
    end
  end

  def native_family_scalar?(type, value)
    case type
    when 'integer' then value.is_a?(Integer) && value.abs <= FAMILY_MAX_SAFE_INTEGER
    when 'number' then native_family_scalar?('integer', value) || (value.is_a?(Float) && value.finite?)
    when 'boolean' then value == true || value == false
    when 'string' then native_family_string?(value)
    end
  end

  def native_family_value?(spec, value)
    native_family_scalar?(spec['type'], value) &&
      (!spec.key?('minimum') || value >= spec['minimum']) &&
      (!spec.key?('maximum') || value <= spec['maximum']) &&
      (!spec.key?('enum') || spec['enum'].include?(value))
  end

  def native_family_parameter_schema(parameters)
    native_family_object(parameters, 'parameters').each_with_object({}) do |(key, declaration), result|
      raise ArgumentError, "invalid parameter identifier #{key}" unless key.match?(/\A[A-Za-z_]\w*\z/)
      spec = native_family_object(declaration, "#{key} declaration")
      unknown = spec.keys - FAMILY_PARAMETER_FIELDS
      raise ArgumentError, "unknown #{key} declaration fields: #{unknown.join(', ')}" unless unknown.empty?
      spec['type'] = spec['type'].to_s if spec['type'].is_a?(Symbol)
      type = spec['type']
      raise ArgumentError, "invalid parameter type for #{key}" unless FAMILY_PARAMETER_TYPES.include?(type)
      %w[label description].each do |field|
        raise ArgumentError, "invalid #{key} #{field}" if spec.key?(field) && !native_family_text?(spec[field], multiline: field == 'description')
      end
      raise ArgumentError, "invalid #{key} required flag" if spec.key?('required') && !native_family_scalar?('boolean', spec['required'])
      numeric = %w[number integer].include?(type)
      if spec.key?('unit')
        raise ArgumentError, "invalid #{key} unit" unless numeric && native_family_text?(spec['unit']) && spec['unit'] == spec['unit'].strip
      end
      %w[minimum maximum].each do |bound|
        raise ArgumentError, "invalid #{key} #{bound}" if spec.key?(bound) && !(numeric && native_family_scalar?(type, spec[bound]))
      end
      if spec.key?('minimum') && spec.key?('maximum') && spec['minimum'] > spec['maximum']
        raise ArgumentError, "inverted bounds for #{key}"
      end
      if spec.key?('enum')
        enum = spec['enum']
        range = spec.reject { |field, _| field == 'enum' }
        valid = enum.is_a?(Array) && !enum.empty? && enum.all? { |entry| native_family_value?(range, entry) }
        # JSON represents 1 and 1.0 as one numeric option.
        valid &&= enum.map { |entry| numeric ? entry.to_r : entry }.uniq.length == enum.length
        raise ArgumentError, "invalid enum for #{key}" unless valid
      end
      raise ArgumentError, "invalid default for #{key}" if spec.key?('default') && !native_family_value?(spec, spec['default'])
      result[key] = spec
    end
  end

  # Retain a read-only, detached copy so callers cannot change a validated
  # declaration while a reviewed operation is pending.
  def native_family_frozen_copy(value)
    case value
    when Hash then value.to_h { |key, item| [key.dup.freeze, native_family_frozen_copy(item)] }.freeze
    when Array then value.map { |item| native_family_frozen_copy(item) }.freeze
    when String then value.encode(Encoding::UTF_8).freeze
    else value
    end
  end

  # SketchUp returns nil from run_procedures, even when the Ruby callback
  # reported errors. Capture the callback while the owning transaction is open.
  module NativeProcedureCallbackMonitor
    def validate(args)
      AlmaSketchupMCP.observe_native_family_callback(:validate,args,@alma_native_family_id) { super }
    end

    def run(args)
      AlmaSketchupMCP.observe_native_family_callback(:run,args,@alma_native_family_id) { super }
    end
  end

  def native_output_has_face?(definition, seen = {})
    return seen[definition] if seen.key?(definition)
    seen[definition] = false
    seen[definition] = definition.entities.any? do |entity|
      entity.is_a?(Sketchup::Face) || (entity.respond_to?(:definition) && native_output_has_face?(entity.definition,seen))
    end
  end

  class NativeProcedureGenerationError < RuntimeError
    attr_reader :diagnostic

    def initialize(report)
      @diagnostic=report
      super("Procedure #{report['family']} / #{report['definition']} (#{report['phase']}, #{JSON.generate(report['parameters'])}): #{report['message']}")
    end
  end

  def native_generation_parameters(parameters)
    parameters.first(32).to_h.transform_values { |v| v.is_a?(String) ? v.slice(0,240) : v }.transform_keys(&:to_s)
  end

  def observe_native_family_callback(phase, args, family)
    stack = Thread.current[:alma_native_generation_stack] || []
    definition = args[:definition] || stack.last&.fetch(:definition)
    family ||= definition&.get_attribute('AlmaSketchupMCP','native_procedure_type') if definition&.respond_to?(:get_attribute)
    family ||= stack.last&.fetch(:family)
    relevant = stack.select { |frame| frame[:definition].equal?(definition) && frame[:family] == family }
    relevant.each { |frame| frame[:running] += 1 } if phase == :run
    begin
      result = yield
      if phase == :run && result == true && definition
        raise 'Procedure generated no output entities' if definition.entities.length.zero?
        if family.to_s.start_with?('alma.timber.') && !native_output_has_face?(definition)
          raise 'Timber output contains no modeled faces'
        end
      end
    rescue StandardError => error
      result = [{ title:'Procedure callback failed', description:error.message }]
    ensure
      relevant.each { |frame| frame[:running] -= 1 } if phase == :run
    end
    if result == true
      if phase == :run && definition
        relevant.each { |frame| frame[:ran] = true }
        definition.remove_instance_variable(:@alma_last_generation_error) if definition.instance_variable_defined?(:@alma_last_generation_error)
      end
      return result
    end
    details = Array(result).map do |item|
      next unless item.is_a?(Hash)
      [item[:title] || item['title'],item[:description] || item['description']].compact.join(' / ')
    end.compact
    report = {'family'=>family,'definition'=>definition&.respond_to?(:name) ? definition.name : nil,
      'phase'=>phase.to_s,'parameters'=>native_generation_parameters(args[:parameters] || {}),
      'message'=>details.empty? ? 'Callback rejected the operation' : details.join(' | ').lines.first.to_s.strip.slice(0,650)}
    definition.instance_variable_set(:@alma_last_generation_error,report) if phase == :run && definition
    owner_model = args[:model] || (definition.model if definition&.respond_to?(:model))
    stack.each do |frame|
      same_model = owner_model && frame[:definition].respond_to?(:model) && frame[:definition].model.equal?(owner_model)
      frame[:error] ||= report if relevant.include?(frame) || (same_model && frame[:running].positive?)
    end
    result
  end

  def checked_native_generation(definition, family, parameters = {})
    return yield unless native_procedure_family_catalog.key?(family)
    stack = Thread.current[:alma_native_generation_stack] ||= []
    frame = {definition:definition,family:family,ran:false,running:0}
    stack << frame
    context = {'family'=>family,'definition'=>definition.name,'parameters'=>native_generation_parameters(parameters)}
    begin
      begin
        yield
        # A no-op write can leave old output intact. Request a fresh callback.
        definition.run_procedures(:force) unless frame[:ran] || frame[:error]
      rescue NativeProcedureGenerationError
        raise
      rescue StandardError => error
        raise NativeProcedureGenerationError.new(frame[:error] || context.merge('phase'=>'dispatch','message'=>error.message.lines.first.to_s.strip.slice(0,650)))
      end
      generic = defined?(TimberGenericProcedures) && (family == 'alma.timber.assembly' || family.start_with?('alma.timber.generic.'))
      if generic
        if frame[:error]
          TimberGenericProcedures.clear_deferred!(definition)
        else
          begin
            TimberGenericProcedures.finish_deferred!(definition)
          rescue NativeProcedureGenerationError
            raise
          rescue StandardError => error
            TimberGenericProcedures.clear_deferred!(definition)
            raise NativeProcedureGenerationError.new(context.merge('phase'=>'post_generation_binding','message'=>error.message))
          end
        end
      end
      raise NativeProcedureGenerationError.new(frame[:error]) if frame[:error]
      unless frame[:ran] && definition.procedural? && definition.entities.length.positive?
        raise NativeProcedureGenerationError.new(context.merge('phase'=>'verify','message'=>'Missing successful callback or generated output'))
      end
      if family.start_with?('alma.timber.') && !native_output_has_face?(definition)
        raise NativeProcedureGenerationError.new(context.merge('phase'=>'verify','message'=>'No modeled faces remained after the host returned'))
      end
      true
    ensure
      stack.pop
      Thread.current[:alma_native_generation_stack] = nil if stack.empty?
    end
  end

  def register_native_procedure_family(id:, version:, description:, parameters:, control_geometry:, procedure:, name: nil)
    raise 'SketchUp 2027 custom Procedures API unavailable' unless defined?(Sketchup::Procedure) && Sketchup.respond_to?(:register_procedure)
    raise ArgumentError, 'expected a Sketchup::Procedure' unless procedure.is_a?(Sketchup::Procedure)
    raise ArgumentError, 'expected qualified procedure family ID' unless id.is_a?(String) && id.match?(/\A[a-zA-Z][\w-]*(?:\.[\w-]+)+\z/) && id.length <= 128
    raise ArgumentError, 'expected positive integer version' unless native_family_scalar?('integer', version) && version.positive?
    raise ArgumentError, 'invalid family name' unless name.nil? || native_family_text?(name)
    raise ArgumentError, 'expected a description and control geometry declaration' unless [description, control_geometry].all? { |s| native_family_text?(s, multiline: true) }
    catalog = native_procedure_family_catalog
    raise ArgumentError, "duplicate procedure family #{id}" if catalog.key?(id)
    declaration = native_family_frozen_copy({ 'id' => id, 'version' => version, 'name' => name,
      'description' => description, 'parameters' => native_family_parameter_schema(parameters),
      'control_geometry' => control_geometry }.compact)
    procedure.instance_variable_set(:@alma_native_family_id,id)
    procedure.singleton_class.prepend(NativeProcedureCallbackMonitor) unless procedure.is_a?(NativeProcedureCallbackMonitor)
    raise ArgumentError, "SketchUp refused procedure registration for #{id}" unless Sketchup.register_procedure(procedure)
    @native_procedure_family_registry = catalog.merge(id => declaration).freeze
    id
  end

  def native_procedure_family_catalog
    @native_procedure_family_registry || {}.freeze
  end

  def validate_native_family_parameters(type, values, complete: false)
    specs = native_procedure_family_catalog.fetch(type).fetch('parameters')
    raise ArgumentError, 'expected a parameter object' unless values.is_a?(Hash)
    values.each do |key, value|
      spec = specs.fetch(key) { raise ArgumentError, "unknown #{type} parameter #{key}" }
      raise ArgumentError, "invalid #{type} parameter #{key}" unless native_family_value?(spec, value)
    end
    if complete
      missing = specs.keys.select { |key| specs[key]['required'] && !specs[key].key?('default') && !values.key?(key) }
      raise ArgumentError, "missing parameters: #{missing.join(', ')}" unless missing.empty?
    end
    values
  end
end
