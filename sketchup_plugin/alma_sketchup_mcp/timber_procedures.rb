# frozen_string_literal: true

require 'json'
require_relative 'native_procedure_registry'
require_relative 'timber_rule_compiler'
require_relative 'timber_part_graph'

module AlmaSketchupMCP
  # These procedures use explicit millimetres in both the declarative UI and
  # the MCP schema, as do the contemporary Chinese assembly recipes.
  module TimberProcedures
    PREFIX = 'alma.timber.'
    WINDOW = PREFIX + 'lattice_window'
    BAY = PREFIX + 'window_bay'
    MM_PER_INCH = 25.4
    WINDOW_ROLES = %w[left_window right_window].freeze
    extend self

    def mm(value)
      value.to_f / MM_PER_INCH
    end

    def field(label, min, max, default, type = 'number')
      { 'type' => type, 'minimum' => min, 'maximum' => max, 'default' => default,
        'label' => label, 'unit' => type == 'integer' ? 'count' : 'mm' }
    end

    WINDOW_FIELDS = {
      'bars' => field('窗棂数', 1, 16, 6, 'integer'),
      'width_mm' => field('窗宽（mm）', 300, 4000, 1000),
      'height_mm' => field('窗高（mm）', 300, 4000, 1200),
      'panel_depth_mm' => field('窗厚（mm）', 30, 200, 70),
      'frame_width_mm' => field('框宽（mm）', 20, 150, 55),
      'base_mm' => field('槛底标高（mm）', 0, 2000, 0),
      'material_name' => { 'type'=>'string', 'label'=>'材质', 'default'=>'' }
    }.freeze
    BAY_FIELDS = {
      'bay_width_mm' => field('柱中面阔（mm）', 2400, 9000, 3600),
      'depth_mm' => field('柱中进深（mm）', 1200, 6000, 2400)
    }.freeze

    def control_windows(entities)
      instances = entities.grep(Sketchup::ComponentInstance)
      windows = WINDOW_ROLES.to_h { |role| [role, instances.select { |entry| entry.name == role }] }
      raise ArgumentError, '开间需要两扇控制窗，分别命名 left_window 和 right_window' unless
        entities.length == 2 && windows.values.all? { |matches| matches.length == 1 }
      windows.transform_values do |matches|
        instance = matches.first
        family = instance.definition.get_attribute('AlmaSketchupMCP', 'native_procedure_type')
        raise ArgumentError, '开间的控制窗须为可编辑的窗棂构件' unless instance.definition.procedural? && family == WINDOW
        instance
      end
    end

    def prism(entities, name, profile, extrusion)
      group = entities.add_group
      group.name = name
      points = profile.map { |v| v.map { |coord| mm(coord) } }
      face = group.entities.add_face(points)
      raise ArgumentError, "无法创建构件 #{name}" unless face
      face.reverse! if face.normal.dot(Geom::Vector3d.new(extrusion)) < 0
      face.pushpull(mm(Math.sqrt(extrusion.sum { |v| v * v })))
      group
    end

    def box(entities, name, x, y, z, w, d, h)
      prism(entities, name, [[x,y,z],[x+w,y,z],[x+w,y+d,z],[x,y+d,z]], [0,0,h])
    end

    def make_window(entities, p)
      w, h, n = p.values_at('width_mm', 'height_mm', 'bars')
      f, d, z = p.fetch('frame_width_mm',55.0), p.fetch('panel_depth_mm',70.0), p.fetch('base_mm',0)
      box(entities, '下槛', 0,-d/2,z,w,d,f)
      box(entities, '上槛', 0,-d/2,z+h-f,w,d,f)
      box(entities, '左框', 0,-d/2,z+f,f,d,h-2*f)
      box(entities, '右框', w-f,-d/2,z+f,f,d,h-2*f)
      (1..n).each { |i| box(entities, "棂-#{i}", f+(w-2*f)*i/(n+1)-12,-d/4,z+f,24,d/2,h-2*f) }
    end

    def make_bay(entities, p, windows)
      span, depth = p.values_at('bay_width_mm', 'depth_mm')
      height, column, beam = 2800.0, 160.0, 180.0
      [0.0, span].each_with_index do |x, i|
        [0.0, depth].each_with_index { |y, j| box(entities, "column-#{i}-#{j}", x-column/2,y-column/2,0,column,column,height) }
        box(entities, "cross-beam-#{i}", x-column/2,-column/2,height,column,depth+column,beam)
      end
      [0.0,depth].each_with_index { |y,i| box(entities, "purlin-#{i}", -column/2,y-60,height+beam,span+column,120,120) }
      roof = entities.add_group
      roof.name = 'roof_unit'
      z = height+beam+120
      # A two-plane roof bearing directly over both eave purlins.
      [[-300, z-150, depth/2, z+depth/4], [depth/2,z+depth/4,depth+300,z-150]].each_with_index do |(y1,z1,y2,z2), i|
        x = -300.0
        prism(roof.entities, "roof-panel-#{i}", [[x,y1,z1],[x,y2,z2],[x,y2,z2+45],[x,y1,z1+45]], [span+600,0,0])
      end
      free = (span-column)/2.0
      WINDOW_ROLES.each_with_index do |role, index|
        control = windows.fetch(role)
        wp = control.definition.get_procedure_parameters.transform_keys(&:to_s)
        width = wp.fetch('width_mm')
        raise ArgumentError, '控制窗宽度超过半跨净宽' if width > free
        x = column/2+free*index+(free-width)/2
        out = entities.add_instance(control.definition, Geom::Transformation.translation([mm(x), 0, mm(800)]))
        out.name = role
        out.material = control.material if control.material
      end
    end

    def attach!(definition, family, parameters)
      AlmaSketchupMCP.checked_native_generation(definition,family,parameters) { definition.attach_procedure(family,parameters) }
      raise "Procedure attachment failed: #{family}" unless definition.procedural? && definition.entities.length.positive?
      definition.set_attribute('AlmaSketchupMCP','native_procedure_type',family)
      definition.set_attribute('AlmaSketchupMCP','native_procedure_version',1)
    end

    # Invoked inside build_model's single transaction, after absence checks.
    # This operation can only allocate new model resources.
    def create_window_bay!(model, op)
      raise ArgumentError, 'Unknown timber bay creation fields' unless
        (op.keys - %w[op id name origin parameters]).empty?
      id, name = op.values_at('id','name')
      raise ArgumentError, 'A fresh bay ID/name is required' unless id.is_a?(String) && id.match?(/\A[a-zA-Z0-9_-]{1,96}\z/) &&
        name.is_a?(String) && name.length.between?(1,96) && !name.match?(/[\x00-\x1f]/)
      raise ArgumentError, 'Bay ID/name is already in use' if model.entities.any? { |e|
        (e.respond_to?(:name) && e.name == name) || (e.respond_to?(:get_attribute) && e.get_attribute('AlmaSketchupMCP','id') == id)
      } || %w[window bay].any? { |key| model.definitions["#{id}/#{key}"] }
      origin = op.fetch('origin',[0,0,0])
      raise ArgumentError, 'Expected three finite placement coordinates' unless origin.is_a?(Array) && origin.length == 3 &&
        origin.all? { |v| v.is_a?(Numeric) && v.finite? }
      fields = op.fetch('parameters',{})
      raise ArgumentError, 'Unexpected bay parameters' unless fields.is_a?(Hash) && (fields.keys - BAY_FIELDS.keys - WINDOW_FIELDS.keys).empty?
      wp = WINDOW_FIELDS.transform_values { |v| v['default'] }.merge(fields.select { |key,_| WINDOW_FIELDS.key?(key) })
      bp = BAY_FIELDS.transform_values { |v| v['default'] }.merge(fields.select { |key,_| BAY_FIELDS.key?(key) })
      AlmaSketchupMCP.validate_native_family_parameters(WINDOW, wp, complete:true)
      AlmaSketchupMCP.validate_native_family_parameters(BAY, bp, complete:true)
      raise ArgumentError, 'Window dimensions do not fit this bay' if wp['width_mm'] > (bp['bay_width_mm']-160)/2.0 ||
        (wp['width_mm']-2*wp['frame_width_mm'])/(wp['bars']+1.0) <= 24 || wp['height_mm'] <= 2*wp['frame_width_mm']+50
      win = model.definitions.add("#{id}/window")
      win.entities.add_cpoint(ORIGIN)
      bay = model.definitions.add("#{id}/bay")
      root = model.entities.add_instance(bay, Geom::Transformation.translation(origin.map { |x| mm(x) }))
      root.name = name
      root.set_attribute('AlmaSketchupMCP','id',id)
      free = (bp['bay_width_mm']-160)/2.0
      WINDOW_ROLES.each_with_index do |role,i|
        x = 80+free*i+(free-wp['width_mm'])/2.0
        window = bay.entities.add_instance(win, Geom::Transformation.translation([mm(x),0,mm(800)]))
        window.name = role
        window.set_attribute('AlmaSketchupMCP','id',role)
        window.set_attribute('AlmaTimber','source_role',role)
      end
      attach!(win,WINDOW,wp)
      attach!(bay,BAY,bp)
      root.set_attribute('AlmaTimber','creation_source',JSON.generate({version:1, family:BAY, parameters:bp,
        window_parameters:wp, control_roles:WINDOW_ROLES}))
      root
    end

    if defined?(Sketchup::Procedure) && Sketchup.respond_to?(:register_procedure)
      class Family < Sketchup::Procedure
        prepend AlmaSketchupMCP::NativeProcedureCallbackMonitor

        def initialize(id, title, fields)
          @family, @fields = id, fields
          super(id: id, description: title, version: 1)
        end

        def declare_params_and_ui(_args)
          @fields.transform_values do |s|
            next({ 'widgetType'=>'text','valueType'=>'string','label'=>s.fetch('label') }) if s['type']=='string'
            { 'widgetType'=>'text', 'valueType'=>s['type']=='integer' ? 'int' : 'float',
              'label'=>s.fetch('label'), 'minValue'=>s.fetch('minimum'), 'maxValue'=>s.fetch('maximum') }
          end.to_json
        end

        def inputs(args)
          p = @fields.transform_values { |s| s.fetch('default') }.merge(args.fetch(:parameters).transform_keys(&:to_s))
          AlmaSketchupMCP.validate_native_family_parameters(@family, p, complete: true)
          if @family == WINDOW
            raise ArgumentError, '窗棂无法在净宽内均匀排布' if (p['width_mm']-2*p['frame_width_mm'])/(p['bars']+1.0) <= 24 || p['height_mm'] <= 2*p['frame_width_mm']+50
          end
          p
        end

        def validate(args)
          p = inputs(args)
          if @family == BAY
            windows = TimberProcedures.control_windows(args.fetch(:control_entities))
            widths = windows.values.map { |i| i.definition.get_procedure_parameters.transform_keys(&:to_s).fetch('width_mm') }
            raise ArgumentError, '开间净宽不足以布置两扇窗' if widths.max > (p['bay_width_mm']-160)/2
          end
          true
        rescue ArgumentError, KeyError => e
          [{ title: '中式构件参数', description: e.message }]
        end

        def run(args)
          definition = args.fetch(:definition)
          check = validate(args.merge(control_entities: definition.control_entities))
          return check unless check == true
          p = inputs(args)
          material_name = @family == WINDOW ? p.fetch('material_name','') : ''
          material = args.fetch(:model).materials[material_name] unless material_name.empty?
          return [{ title:'材质不可用',description:material_name }] if !material_name.empty? && !material
          output = definition.entities
          output.clear!
          if @family == WINDOW
            TimberProcedures.make_window(output,p)
            output.grep(Sketchup::Group).each { |g| g.material = material } if material
          else
            TimberProcedures.make_bay(output,p,TimberProcedures.control_windows(definition.control_entities))
          end
          true
        end
      end

      def register!
        [[WINDOW, '中式格栅窗', WINDOW_FIELDS, '参数直接生成格栅窗。'],
         [BAY, '中式开间', BAY_FIELDS, '两扇窗作为输入，实例名为 left_window、right_window。']].each do |id,title,fields,controls|
          next if AlmaSketchupMCP.native_procedure_family_catalog.key?(id)
          AlmaSketchupMCP.register_native_procedure_family(id: id, version: 1, description: title, parameters: fields,
            control_geometry: controls, procedure: Family.new(id, title, fields))
        end
      end
      def selected_control_window(model)
        path = model.active_path
        return unless path && !path.empty? && model.selection.length == 1
        bay = path.last
        return unless bay.respond_to?(:definition) && bay.definition.get_attribute('AlmaSketchupMCP','native_procedure_type') == BAY
        window = model.selection.first
        return unless control_windows(bay.definition.control_entities).values.include?(window)
        return if window.locked? || path.any?(&:locked?)
        window
      end

      # Native parameters live on a definition. Isolate the selected control
      # instance before the native panel edits it so the other window retains
      # its original parameters even when the bay subsequently regenerates.
      def edit_single_window!(model, window)
        raise ArgumentError, '请选择当前开间中的一扇控制窗' unless selected_control_window(model) == window
        path = model.active_path.to_a
        raise ArgumentError, '请先将共享的上层组件设为唯一' if path.any? { |i| i.definition.instances.length > 1 }
        model.start_operation('仅编辑此扇窗', true)
        begin
          if window.definition.instances.length > 1
            prior = window.definition
            window.make_unique
            raise '选中窗未成功独立' if window.definition == prior || !window.definition.procedural?
          end
          model.commit_operation
        rescue StandardError
          model.abort_operation
          raise
        end
        # Entity Info binds its procedure fields to the selected instance.
        # Entering the window's geometry here would clear that selection.
        model.selection.clear
        model.selection.add(window)
        UI.show_inspector('EntityInfo')
        window
      end

      register!
      if defined?(UI) && UI.respond_to?(:add_context_menu_handler) && !@window_menu
        UI.add_context_menu_handler do |menu|
          model = Sketchup.active_model
          window = selected_control_window(model) if model
          selected = model.selection.first if model && model.selection.length == 1
          if selected.is_a?(Sketchup::ComponentInstance) && selected.definition.get_attribute('AlmaSketchupMCP','native_procedure_type') == BAY
            submenu = menu.add_submenu('编辑开间内的窗')
            WINDOW_ROLES.each_with_index do |role,index|
              submenu.add_item(index.zero? ? '仅编辑左窗' : '仅编辑右窗') do
                begin
                  raise ArgumentError, '当前开间已改变，请重新选择' unless model == Sketchup.active_model && selected.valid? && model.selection.include?(selected)
                  path = Array(model.active_path)
                  raise ArgumentError, '请先将共享的上层组件设为唯一' if path.any? { |i| i.locked? || i.definition.instances.length > 1 }
                  raise ArgumentError, '开间已锁定' if selected.locked?
                  if selected.definition.instances.length > 1
                    model.start_operation('仅编辑此开间',true)
                    begin
                      selected.make_unique
                      raise '开间未成功独立' unless selected.definition.procedural? && selected.definition.instances.length == 1
                      model.commit_operation
                    rescue StandardError
                      model.abort_operation
                      raise
                    end
                  end
                  model.active_path = path + [selected]
                  child = control_windows(selected.definition.control_entities).fetch(role)
                  model.selection.clear
                  model.selection.add(child)
                  edit_single_window!(model, child)
                rescue ArgumentError, RuntimeError => e
                  UI.messagebox(e.message)
                end
              end
            end
          end
          if window
            menu.add_item('仅编辑此扇窗的参数') do
              begin
                edit_single_window!(model, window)
              rescue ArgumentError, RuntimeError => e
                UI.messagebox(e.message)
              end
            end
          end
        end
        @window_menu = true
      end
    end
  end
end
