# frozen_string_literal: true

# Load this file explicitly in SketchUp 2027 after the MCP extension.
# Select an ordinary component instance and attach example.geometry.square
# with parameters { "side_cm": 20 }. The square is generated in its local XY plane.
require 'json'

module ExampleGeometry
  class Square < Sketchup::Procedure
    ID = 'example.geometry.square'
    VERSION = 1
    TITLE = 'Square plate outline'
    SIDE = { type: 'number', label: 'Side (cm)', description: 'Length of one side.',
             unit: 'cm', minimum: 1, maximum: 1000, default: 20 }.freeze

    def initialize
      super(id: ID, description: TITLE, version: VERSION)
    end

    def declare_params_and_ui(_args)
      { side_cm: { widgetType: 'text', valueType: 'float', label: SIDE[:label],
                   minValue: SIDE[:minimum], maxValue: SIDE[:maximum] } }.to_json
    end

    def side_cm(args)
      args.fetch(:parameters).transform_keys(&:to_s).fetch('side_cm', SIDE[:default])
    end

    def validate(args)
      side = side_cm(args)
      side.is_a?(Numeric) && side.finite? && side.between?(SIDE[:minimum], SIDE[:maximum])
    end

    def run(args)
      return false unless validate(args)
      side_inches = side_cm(args) / 2.54
      output = args.fetch(:definition).entities
      output.clear!
      !!output.add_face([0, 0, 0], [side_inches, 0, 0], [side_inches, side_inches, 0], [0, side_inches, 0])
    end
  end

  unless AlmaSketchupMCP.native_procedure_family_catalog.key?(Square::ID)
    AlmaSketchupMCP.register_native_procedure_family(id: Square::ID, version: Square::VERSION,
      name: Square::TITLE, description: 'Generates a square face in the local XY plane.',
      control_geometry: 'No input geometry required.', parameters: { side_cm: Square::SIDE }, procedure: Square.new)
  end
end
