# frozen_string_literal: true

module AlmaSketchupMCP
  IFC_FILTERS_2027 = %w[preserve_origin tags_handling ifc_types_filter entity_names_filter guids_filter filter_mode].freeze
  IFC_EXPORT_2026 = %w[ifc_version standard_ifc_hierarchy selectionset_only hidden_geometry tessellated_geometry show_summary].freeze
  IFC_EXPORT_LEGACY = %w[hidden_geometry doublesided_faces ifc_mapped_items ifc_types show_summary].freeze
  # These are documented Ruby options. Extra 2027 dialog controls have no
  # published Ruby key and cannot be verified by a successful Model#export.
  CAD_IMPORT_KEYS = %w[show_summary import_materials merge_coplanar_faces orient_faces preserve_origin].freeze
  CAD_EXPORT_KEYS = %w[acad_version faces_flag construction_geometry dimensions text edges materials show_summary].freeze

  def exchange_options(options, filename, direction)
    raise 'File options must be an object' unless options.is_a?(Hash)
    ext = File.extname(filename).downcase
    case ext
    when '.ifc'
      if direction == :import
        desktop_object(options, ['show_summary'] + IFC_FILTERS_2027, 'IFC import')
        if (options.keys & IFC_FILTERS_2027).any? && Sketchup.version.to_i < 27
          raise QueueGuardError.new('OPERATION_NOT_ALLOWED', "IFC import options require SketchUp 2027+. Host: #{Sketchup.version}.",
                                    { 'required_feature' => 'ifc_import_options', 'host_version' => Sketchup.version.to_s })
        end
        %w[ifc_types_filter entity_names_filter guids_filter].each do |key|
          next unless options.key?(key)
          raise "#{key} must contain strings" unless options[key].is_a?(Array) && options[key].all? { |s| s.is_a?(String) && !s.empty? }
        end
        if options.key?('tags_handling') && !%w[use_ifc_classes use_ifc_layers do_not_create_tags].include?(options['tags_handling'])
          raise 'Invalid IFC tags_handling'
        end
        if options.key?('filter_mode') && !%w[and or].include?(options['filter_mode'].to_s.downcase)
          raise 'IFC filter_mode must be and or or'
        end
        if options.key?('preserve_origin') && ![true, false].include?(options['preserve_origin'])
          raise 'preserve_origin must be boolean'
        end
      else
        allowed = Sketchup.version.to_i >= 26 ? IFC_EXPORT_2026 : IFC_EXPORT_LEGACY
        desktop_object(options, allowed, 'documented IFC export options for SketchUp ' + Sketchup.version)
        if options.key?('ifc_version') && !['IFC 2x3', 'IFC 4'].include?(options['ifc_version'])
          raise 'ifc_version must be IFC 2x3 or IFC 4'
        end
        if options.key?('ifc_types') && !(options['ifc_types'].is_a?(Array) && options['ifc_types'].all? { |type| type.is_a?(String) })
          raise 'ifc_types must contain strings'
        end
        exchange_boolean_options(options, allowed - %w[ifc_version ifc_types])
      end
    when '.dwg', '.dxf'
      if direction == :import && options.key?('merge_coplaner_faces')
        # SketchUp still accepts the original public spelling used in 2018.
        options = options.dup
        original = options.delete('merge_coplaner_faces')
        if options.key?('merge_coplanar_faces') && original != options['merge_coplanar_faces']
          raise 'Conflicting values for merge_coplanar_faces and merge_coplaner_faces'
        end
        options['merge_coplanar_faces'] = original
      end
      allowed = direction == :import ? CAD_IMPORT_KEYS : CAD_EXPORT_KEYS
      desktop_object(options, allowed, 'documented DWG/DXF Ruby options')
      exchange_boolean_options(options, allowed - ['acad_version'])
    when '.usd', '.usda', '.usdc', '.usdz', '.trb'
      desktop_object(options, %w[show_summary], 'documented Ruby exchange options for this format')
    end
    if options.key?('show_summary') && ![true, false].include?(options['show_summary'])
      raise 'show_summary must be boolean'
    end
    options.transform_keys(&:to_sym)
  end

  def exchange_boolean_options(options, keys)
    (keys & options.keys).each do |key|
      raise "#{key} must be boolean" unless [true, false].include?(options[key])
    end
  end
end
