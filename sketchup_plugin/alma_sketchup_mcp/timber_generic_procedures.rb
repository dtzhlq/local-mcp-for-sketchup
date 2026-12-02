# frozen_string_literal: true

require 'json'
require_relative 'native_procedure_registry'
require_relative 'timber_generic_fields'
require_relative 'timber_rule_compiler'
require_relative 'timber_part_graph'
require_relative 'timber_linear_procedures'

module AlmaSketchupMCP
  module TimberGenericProcedures
    extend self
    F = TimberGenericFields
    DICT = 'AlmaTimberGeneric'
    META = 'AlmaSketchupMCP'

    def data(entity, key)
      raw = entity.get_attribute(DICT,key)
      raw && JSON.parse(raw)
    end

    def read_params(definition)
      definition.get_procedure_parameters.transform_keys(&:to_s)
    end

    def source_for(controls)
      marker=controls.find { |e| e.get_attribute(DICT,'source') }
      raise ArgumentError,'该构件缺少原始装配规则和稳定的构件 ID' unless marker
      data(marker,'source')
    end

    def root_source_for(entities,definition=nil)
      stored=definition && data(definition,'source')
      return stored if stored
      instance=entities.find { |e| e.get_attribute(DICT,'source') }
      return data(instance,'source') if instance
      # Early definitions kept the root binding on one input occurrence. If
      # make_unique omitted that attribute, all surviving native member inputs
      # still carry the exact authored task and palette.
      seeds=index_controls(entities).values.map { |i| source_for(i.definition.control_entities).values_at('task','material_map') }.uniq
      raise ArgumentError,'开间的原始控制来源缺失或不一致' unless seeds.one?
      task,materials=seeds.first
      if definition && definition.get_attribute(DICT,'signature')!=TimberRuleCompiler.compile(task).fetch('recipe_signature')
        raise ArgumentError,'原始控制件与开间规则签名不一致'
      end
      {'task'=>task,'material_map'=>materials,'defaults'=>F.root_params(task)}
    end

    def store_source(marker, source)
      marker.set_attribute(DICT,'source',JSON.generate(source))
    end

    def controls(definition)
      index_controls(definition.control_entities)
    end

    # A native make_unique may supply a new occurrence PID. Its attached
    # procedure still carries the authored member ID on the input marker.
    def control_slot(instance)
      direct=instance.get_attribute(DICT,'slot')
      member=instance.definition
      return unless member.procedural? && member.get_attribute(META,'native_procedure_type').to_s.start_with?('alma.timber.generic.')
      authored=member.get_attribute(DICT,'authored_slot') || source_for(member.control_entities)['slot']
      raise ArgumentError,"控制件标识 #{direct} 与原始构件 #{authored} 不一致" if direct && direct!=authored
      authored
    end

    def index_controls(entities)
      entities.grep(Sketchup::ComponentInstance).each_with_object({}) do |instance,result|
        slot=control_slot(instance)
        raise ArgumentError,'开间装配的构件标识缺失' unless slot
        raise ArgumentError,"开间装配的构件标识重复 #{slot}" if result.key?(slot)
        result[slot]=instance
      end
    end

    def static_controls(definition)
      all=definition.control_entities.to_a
      original=all.find { |i| i.is_a?(Sketchup::ComponentInstance) && i.get_attribute(DICT,'source') }
      raise ArgumentError,'构件缺少带有原始造型的控制实例' unless original
      [original,all-[original]]
    end

    # Hash the source definition rather than the wrapper occurrence. Cloning
    # the wrapper alone leaves its shape and local placement intact.
    def control_shape_digest(original,extra)
      raw=AlmaSketchupMCP.native_procedure_entities_digest(original.definition.entities)
      extras=extra.empty? ? nil : AlmaSketchupMCP.native_procedure_entities_digest(extra)
      Digest::SHA256.hexdigest(JSON.generate([raw,original.transformation.to_a,extras]))
    end

    def customized_control?(definition)
      return true if TimberLinearProcedures.modified?(definition)
      baseline=definition.get_attribute(DICT,'seed_control_digest')
      return control_shape_digest(*static_controls(definition))!=baseline if baseline
      source=source_for(definition.control_entities)
      !source['static_seed'] && !projection_extras(definition).empty?
    end

    def custom_slot_ids(definition)
      ids=controls(definition).select { |_,i| recorded_custom_control?(i.definition) }.keys
      definition.entities.grep(Sketchup::ComponentInstance).each do |visible|
        slot=visible.get_attribute(DICT,'slot')
        ids << slot if slot && !ids.include?(slot) && TimberLinearProcedures.modified?(visible.definition)
      end
      ids
    end

    def recorded_custom_control?(definition)
      return true if TimberLinearProcedures.modified?(definition)
      current=definition.get_attribute(DICT,'last_control_digest')
      baseline=definition.get_attribute(DICT,'seed_control_digest')
      current && (baseline ? baseline!=current : current!='unmodified-projection')
    end

    def projection_extras(definition)
      definition.control_entities.to_a.reject { |i| i.get_attribute(DICT,'source') }
    end

    def copy_static_controls(definition,original,extra)
      output=definition.entities
      output.clear!
      output.add_copy(original.definition.entities.to_a,transform:original.transformation)
      output.add_copy(extra,transform:Geom::Transformation.new) unless extra.empty?
    end

    def patch_from(defaults,values)
      unknown=values.keys-defaults.keys
      raise ArgumentError,"该构件没有这些可编辑参数 #{unknown.join(', ')}" unless unknown.empty?
      values.reject { |k,v| defaults[k]==v }.to_h do |k,v|
        [k,%w[start_mm end_mm].include?(k) ? JSON.parse(v) : v]
      end
    end

    def root_edits(source,params)
      seed=source.fetch('task')
      delta=patch_from({'member_overrides'=>'{}'}.merge(source.fetch('defaults')),params)
      extra=delta.delete('project_parameters')
      other=extra ? JSON.parse(extra) : {}
      raise ArgumentError,'其他设计参数的 ID 须与原装配一致' unless other.is_a?(Hash) &&
        (!extra || other.keys.sort==JSON.parse(source.fetch('defaults').fetch('project_parameters')).keys.sort)
      topo=JSON.parse(delta.delete('topology_changes') || '[]')
      members=JSON.parse(delta.delete('member_overrides') || '{}')
      raise ArgumentError,'构件覆盖须按原始构件 ID 分组' unless members.is_a?(Hash) && members.values.all? { |p| p.is_a?(Hash) }
      design=other.merge(delta.to_h do |key,v|
        real=F.aliases(seed).fetch(key)
        [real,F.in_source_units(seed,real,key=='bay_lengths' ? JSON.parse(v) : v,reverse:true)]
      end)
      {'design'=>design,'topology'=>topo,'members'=>members}
    end

    def member_delta(instance)
      definition=instance.definition
      source=source_for(definition.control_entities)
      prior=source.dig('context','members',source.fetch('slot')) || {}
      observed=read_params(definition)
      pinned=(data(instance,'explicit_fields') || []).to_h do |key|
        value=observed.fetch(key)
        [key,%w[start_mm end_mm].include?(key) ? JSON.parse(value) : value]
      end
      prior.merge(patch_from(source.fetch('defaults'),observed)).merge(pinned)
    end

    def request(source,edits)
      task=source.fetch('task')
      any=!edits.fetch('design',{}).empty? || !edits.fetch('topology',[]).empty? || edits.fetch('members',{}).any? { |_,p| !p.empty? }
      any ? task.merge('generic_edits'=>edits) : task
    end

    def member_recipe(source,params)
      edits=source.fetch('context',{'design'=>{},'topology'=>[],'members'=>{}})
      delta=patch_from(source.fetch('defaults'),params)
      if !delta.empty?
        all=edits.fetch('members',{})
        id=source.fetch('slot')
        edits=edits.merge('members'=>all.merge(id=>(all[id]||{}).merge(delta)))
      end
      return [nil, source.fetch('geometry_hash')] if delta.empty? && source['static_seed']
      recipe=TimberRuleCompiler.compile(request(source,edits))
      slot=recipe.fetch('native_slots').find { |s| s['id']==source['slot'] }
      raise ArgumentError,'该构件当前规则没有可生成的几何' unless slot && slot['part_id']
      [recipe,slot.fetch('geometry_hash')]
    end

    def eval_root(entities,source,params)
      edits=root_edits(source,params)
      children=index_controls(entities)
      children.each do |id,i|
        diff=member_delta(i)
        edits['members'][id]=(edits['members'][id]||{}).merge(diff) unless diff.empty?
      end
      recipe=TimberRuleCompiler.compile(request(source,edits))
      [recipe,edits,children]
    end

    def copy_instance(output, original, definition=original.definition, transformation=original.transformation)
      instance=output.add_instance(definition,transformation)
      instance.name=original.name
      original.attribute_dictionaries&.each do |dictionary|
        next if dictionary.name==DICT || dictionary.name.start_with?('SU_')
        dictionary.each_pair { |key,value| instance.set_attribute(dictionary.name,key,value) }
      end
      instance.material=original.material if original.material
      instance.layer=original.layer
      instance.hidden=original.hidden?
      instance
    end

    def copied_attributes(instance)
      attributes={}
      instance.attribute_dictionaries&.each do |dictionary|
        next if dictionary.name==DICT || dictionary.name.start_with?('SU_')
        dictionary.each_pair { |key,value| attributes[[dictionary.name,key]]=value }
      end
      attributes
    end

    def synchronize_output(instance,control,member,transform)
      instance.definition=member unless instance.definition==member
      matrix=->(t) { AlmaSketchupMCP.revision_native_output_linear_transformation(t.to_a) }
      instance.transformation=transform unless matrix.call(instance.transformation)==matrix.call(transform)
      instance.name=control.name unless instance.name==control.name
      instance.material=control.material unless instance.material==control.material
      instance.layer=control.layer unless instance.layer==control.layer
      instance.hidden=control.hidden? unless instance.hidden? == control.hidden?
      before=copied_attributes(instance)
      after=copied_attributes(control)
      (before.keys-after.keys).each { |dict,key| instance.delete_attribute(dict,key) }
      after.each { |(dict,key),value| instance.set_attribute(dict,key,value) unless before[[dict,key]]==value }
    end

    def placement(ref)
      mm=ref.fetch('origin',[0,0,0]).map { |n| n.to_f/25.4 }
      rotate=ref.dig('transform','rotateZ') || 0
      Geom::Transformation.translation(mm) * Geom::Transformation.rotation(ORIGIN,Z_AXIS,rotate*Math::PI/180)
    end

    # SketchUp's ProcedureManager can re-enter a parent while attaching a new
    # child. A callback only requests definitions. Build them after it returns
    # and force one publish pass with the prepared definitions.
    def after_callback(definition)
      return if (Thread.current[:alma_native_generation_stack] || []).any? { |frame| frame[:definition].equal?(definition) }
      return unless defined?(UI) && UI.respond_to?(:start_timer)
      @timers ||= {}.compare_by_identity
      return if @timers.key?(definition)
      @timers[definition]=true
      UI.start_timer(0,false) do
        @timers.delete(definition)
        unless definition.valid?
          clear_deferred!(definition)
          next
        end
        begin
          AlmaSketchupMCP.with_atomic_model_transaction(definition.model,'Update timber members') do
            finish_deferred!(definition)
            {'updated'=>true}
          end
        rescue StandardError => error
          definition.instance_variable_set(:@alma_last_generation_error,{
            'family'=>definition.get_attribute(META,'native_procedure_type'),'phase'=>'post_generation_binding','message'=>error.message})
        end
      end
    end

    def prepared(definition,key,&build)
      @pending ||= {}.compare_by_identity
      @active ||= {}.compare_by_identity
      if (job=@active[definition])
        return unless job[:key]==key && job.key?(:definitions)
        job[:consumed]=true
        return job[:definitions]
      end
      @pending[definition]={key:key,build:build}
      after_callback(definition)
      nil
    end

    def clear_deferred!(definition)
      @pending&.delete(definition)
      @retired&.delete(definition)
    end

    def finish_deferred!(definition)
      return if @active&.key?(definition)
      job=@pending&.delete(definition)
      if job
        begin
          @active[definition]=job
          job[:definitions]=job[:build].call
          family=definition.get_attribute(META,'native_procedure_type')
          AlmaSketchupMCP.checked_native_generation(definition,family,read_params(definition)) { definition.run_procedures(:force) }
          raise 'Prepared timber geometry was not published' unless job[:consumed]
        ensure
          @active.delete(definition)
        end
      end
      Array(@retired&.delete(definition)).uniq.each do |previous|
        definition.model.definitions.remove(previous) if previous.valid? && previous.instances.empty?
      end
    end

    def native_member(model,task,recipe,slot,static_definition:nil,context:nil,material_map:{},linear:false)
      family=slot.fetch('family')
      defaults=F.member_params(task,recipe,slot)
      definition=model.definitions.add("#{task['id']} / #{slot['id']}")
      declarations=linear ? TimberLinearProcedures.for_member(recipe,slot.fetch('part_id')) : {}
      unless declarations.empty?
        replacements=TimberLinearProcedures.definitions(model,recipe,declarations,material_map)
        if static_definition
          static_definition=TimberLinearProcedures.fresh_seed(static_definition,replacements)
        else
          static_definition=model.definitions.add("#{task['id']} / #{slot['id']} geometry")
          TimberPartGraph.render(static_definition,recipe,part_id:slot.fetch('part_id'),children:replacements,
            material_map:material_map,procedure_output:true)
        end
      end
      definition.set_attribute(TimberLinearProcedures::DICT,'has_rules',true) unless declarations.empty?
      marker=static_definition ? definition.entities.add_instance(static_definition,Geom::Transformation.new) : definition.entities.add_cpoint(ORIGIN)
      source={'task'=>task,'slot'=>slot.fetch('id'),'part_id'=>slot.fetch('part_id'),'defaults'=>defaults,
        'geometry_hash'=>slot.fetch('geometry_hash'),'static_seed'=>!static_definition.nil?,'material_map'=>material_map}
      source['linear_rules']=true if linear
      source['context']=context if context
      definition.set_attribute(DICT,'authored_slot',slot.fetch('id'))
      store_source(marker,source)
      attach(definition,F.id(family),defaults)
      definition
    end

    def attach(definition,id,params)
      definition.set_attribute(META,'native_procedure_type',id)
      definition.set_attribute(META,'native_procedure_version',1)
      AlmaSketchupMCP.checked_native_generation(definition,id,params) { definition.attach_procedure(id,params) }
      raise "未能生成 #{id}" unless definition.procedural? && definition.entities.length.positive?
    end

    def initialize_root!(definition,task,material_map,fresh:false)
      raise ArgumentError,'Invalid native timber source' unless task.is_a?(Hash) && task.keys.sort==%w[assembly id kind parameters] &&
        task['kind']=='traditional_assembly' && !definition.procedural?
      recipe=TimberRuleCompiler.compile(task)
      yield recipe if block_given?
      slots=recipe.fetch('native_slots').select { |s| s['part_id'] }
      instances=definition.entities.grep(Sketchup::ComponentInstance)
      raise ArgumentError,'原始装配的每个构件均须对应一个控制实例' unless instances.size==slots.size && !slots.empty?
      defaults=F.root_params(task)
      source={'task'=>task,'defaults'=>defaults,'material_map'=>material_map}
      source['linear_rules']=true if fresh
      definition.set_attribute(DICT,'signature',recipe.fetch('recipe_signature'))
      store_source(definition,source)
      slots.each_with_index do |slot,index|
        # The original compiler emits this logical instance name even when the
        # creation scope namespaces its object and definition IDs.
        matches=instances.select { |i| i.name==(slot['placement']['instance_id']||slot['part_id']) }
        raise ArgumentError,"原始装配中找不到唯一构件 #{slot['id']}" unless matches.one?
        instance=matches.first
        member=native_member(definition.model,task,recipe,slot,static_definition:instance.definition,material_map:material_map,linear:fresh)
        instance.definition=member
        instance.set_attribute(DICT,'slot',slot['id'])
        store_source(instance,source) if index.zero?
      end
      attach(definition,F::ROOT,defaults)
    end

    def generate_member(definition,source,params)
      recipe,hash=member_recipe(source,params)
      if TimberLinearProcedures.modified?(definition)
        return if definition.get_attribute(DICT,'geometry_hash')==hash
        raise ArgumentError,"构件 #{source['slot']} 的原生阵列或扫掠控制已手改，需先处理原造型"
      end
      if source['static_seed']
        original,extra=static_controls(definition)
        control_digest=control_shape_digest(original,extra)
        baseline=definition.get_attribute(DICT,'seed_control_digest')
        definition.set_attribute(DICT,'seed_control_digest',control_digest) unless baseline
        if recipe && baseline && baseline!=control_digest
          raise ArgumentError,"构件 #{source['slot']} 带有手工控制几何，须先决定怎样调整这块造型"
        end
      elsif source['static_seed']==false
        extra=projection_extras(definition)
        control_digest=extra.empty? ? 'unmodified-projection' : AlmaSketchupMCP.native_procedure_entities_digest(extra)
        previous=definition.get_attribute(DICT,'geometry_hash')
        if previous && previous!=hash && !extra.empty?
          raise ArgumentError,"构件 #{source['slot']} 有额外的手工控制几何，须先决定怎样适配新尺寸"
        end
      end
      if definition.get_attribute(DICT,'geometry_hash')==hash && definition.entities.length.positive? &&
          (!control_digest || definition.get_attribute(DICT,'last_control_digest')==control_digest)
        # A forced or deferred second callback must leave identical native PIDs
        # intact. A user change to the actual generated geometry invalidates this.
        prior=definition.get_attribute(DICT,'output_digest')
        return if prior && prior==AlmaSketchupMCP.native_procedure_entities_digest(definition.entities,native_output:true)
      end
      if recipe
        material_map=source.fetch('material_map')
        declarations=source['linear_rules'] ? TimberLinearProcedures.for_member(recipe,source.fetch('part_id')) : {}
        children={}
        unless declarations.empty?
          children=prepared(definition,[:linear_member,hash]) do
            TimberLinearProcedures.definitions(definition.model,recipe,declarations,material_map)
          end
          return unless children
        end
        TimberPartGraph.render(definition,recipe,part_id:source.fetch('part_id'),children:children,
          material_map:material_map,procedure_output:true)
        definition.set_attribute(TimberLinearProcedures::DICT,'has_rules',true) unless children.empty?
        definition.entities.add_copy(extra,transform:Geom::Transformation.new) if source['static_seed']==false && !extra.empty?
      else
        copy_static_controls(definition,original,extra)
      end
      definition.set_attribute(DICT,'last_control_digest',control_digest) if control_digest
      definition.set_attribute(DICT,'geometry_hash',hash)
      definition.set_attribute(DICT,'output_digest',AlmaSketchupMCP.native_procedure_entities_digest(definition.entities,native_output:true))
    end

    def generate_root(definition,source,params)
      recipe,edits,children=eval_root(definition.control_entities,source,params)
      existing=definition.entities.grep(Sketchup::ComponentInstance).group_by { |i| i.get_attribute(DICT,'slot') }
      previous=existing.select { |id,instances| id && instances.one? }.transform_values { |instances| instances.first.definition }
      missing=[]
      outputs=recipe.fetch('native_slots').map do |slot|
        next unless slot['part_id']
        id=slot.fetch('id')
        control=children.fetch(id) { raise ArgumentError,"缺少原控制实例 #{id}" }
        candidates=[control.definition,previous[id]].compact
        candidates.reverse! if TimberLinearProcedures.modified?(previous[id])
        selected=candidates.find { |d| d.get_attribute(DICT,'geometry_hash')==slot['geometry_hash'] }
        unless selected
          if customized_control?(control.definition) || TimberLinearProcedures.modified?(previous[id])
            raise ArgumentError,"构件 #{id} 的自定义控制造型需要重新适配其尺寸，原造型已保留"
          end
          missing << slot
        end
        [id,control,selected,placement(slot.fetch('placement'))]
      end.compact
      unless missing.empty?
        key=[:root,missing.map { |slot| [slot.fetch('id'),slot.fetch('geometry_hash')] },edits]
        generated=prepared(definition,key) do
          missing.to_h do |slot|
            member=native_member(definition.model,source.fetch('task'),recipe,slot,context:edits,
              material_map:source.fetch('material_map'),linear:source['linear_rules'])
            member.set_attribute(DICT,'projection',true)
            [slot.fetch('id'),member]
          end
        end
        return unless generated
        outputs.each { |row| row[2] ||= generated.fetch(row.first) }
      end
      removed=edits.fetch('topology',[]).flat_map do |step|
        step.fetch('member_actions',{}).select { |_,decision| decision['action']=='remove' }.keys
      end
      (previous.keys-outputs.map(&:first)-removed).each do |id|
        control=children[id]
        if control && customized_control?(control.definition)
          raise ArgumentError,"构件 #{id} 有自定义控制造型，请在删跨预览中明确处理"
        end
      end
      retained=outputs.map do |id,control,member,transform|
        prior=existing[id]
        if prior && prior.one?
          out=prior.first
          synchronize_output(out,control,member,transform)
        else
          out=copy_instance(definition.entities,control,member,transform)
          out.set_attribute(DICT,'slot',id)
        end
        out
      end
      stale=definition.entities.to_a-retained
      definition.entities.erase_entities(stale) unless stale.empty?
      actual=definition.entities.grep(Sketchup::ComponentInstance)
      raise '装配生成的构件数量与原规则不一致' unless actual.length==outputs.length
      actual_by_slot=actual.to_h { |i| [i.get_attribute(DICT,'slot'),i.definition] }
      seen={}
      outputs.each do |id,_,expected,_|
        member=actual_by_slot[id]
        unless member==expected && AlmaSketchupMCP.native_output_has_face?(member,seen)
          raise "装配构件 #{id} 缺少预期的几何输出"
        end
      end
      retired=previous.values.uniq.select { |d| d.valid? && d.get_attribute(DICT,'projection') && d.instances.empty? }
      unless retired.empty?
        @retired ||= {}.compare_by_identity
        (@retired[definition] ||= []).concat(retired)
        after_callback(definition)
      end
    end

    class Family < Sketchup::Procedure
      prepend AlmaSketchupMCP::NativeProcedureCallbackMonitor

      def initialize(family,title)
        @family=family
        super(id:F.id(family),description:title,version:1)
      end

      def declare_params_and_ui(_args)
        F.schema(@family).transform_values do |s|
          {'widgetType'=>'text','valueType'=>{'number'=>'float','integer'=>'int','string'=>'string'}.fetch(s['type']),
           'label'=>s['label'],'minValue'=>s['minimum'],'maxValue'=>s['maximum']}.compact
        end.to_json
      end

      def get_widget_states(args)
        available=args.fetch(:parameters).keys.map(&:to_s)
        F.schema(@family).keys.to_h { |k| [k,{visible:k!='member_overrides' && available.include?(k)}] }
      end

      def validate(args)
        entities=args.fetch(:control_entities)
        src=@family=='root' ? TimberGenericProcedures.root_source_for(entities,args[:definition]) : TimberGenericProcedures.source_for(entities)
        p=args.fetch(:parameters).transform_keys(&:to_s)
        if @family=='root'
          TimberGenericProcedures.eval_root(args.fetch(:control_entities),src,p)
        else
          TimberGenericProcedures.member_recipe(src,p)
        end
        true
      rescue StandardError => error
        [{title:'中式装配参数',description:error.message}]
      end

      def run(args)
        definition=args.fetch(:definition)
        @publishing ||= {}.compare_by_identity
        if @publishing.key?(definition)
          raise 'Re-entered before the first timber output was built' if definition.entities.length.zero?
          return true
        end
        owner=true
        @publishing[definition]=true
        src=@family=='root' ? TimberGenericProcedures.root_source_for(definition.control_entities,definition) : TimberGenericProcedures.source_for(definition.control_entities)
        values=args.fetch(:parameters).transform_keys(&:to_s)
        if @family=='root'
          TimberGenericProcedures.generate_root(definition,src,values)
        else
          TimberGenericProcedures.generate_member(definition,src,values)
        end
        true
      rescue StandardError => error
        [{title:'中式装配生成',description:error.message}]
      ensure
        @publishing.delete(definition) if owner
      end
    end

    # The native Entity Info panel edits a definition. Resolve the stable control
    # after isolating the selected root, because make_unique changes child PIDs.
    def synchronize_control!(definition,slot_id)
      control=controls(definition).fetch(slot_id)
      raise ArgumentError,'构件已锁定' if control.locked?
      visible=definition.entities.grep(Sketchup::ComponentInstance).find { |i| i.get_attribute(DICT,'slot')==slot_id }
      if visible && visible.definition!=control.definition && visible.definition.get_attribute(DICT,'projection') &&
          visible.definition.get_attribute(DICT,'geometry_hash')!=control.definition.get_attribute(DICT,'geometry_hash') &&
          !customized_control?(control.definition)
        # Rebase onto propagated dimensions only after the published child
        # has incorporated the original control's current local values.
        manual=member_delta(control)
        actual=member_delta(visible)
        control.definition=visible.definition if manual.all? { |key,value| actual[key]==value }
      end
      other_owner=control.definition.instances.any? { |instance| instance!=control && instance!=visible }
      control.make_unique if other_owner
      raise ArgumentError,'构件未保留参数定义' unless control.definition.procedural?
      control
    end

    # Called inside the reviewed edit's SketchUp operation, after the selected
    # root has been isolated. The output occurrence is never a writable target.
    def apply_member_overrides!(definition,raw)
      patches=JSON.parse(raw)
      raise ArgumentError,'构件覆盖须按原始构件 ID 分组' unless patches.is_a?(Hash)
      visible=definition.entities.grep(Sketchup::ComponentInstance).map { |i| i.get_attribute(DICT,'slot') }
      patches.each do |slot,patch|
        raise ArgumentError,"构件 #{slot} 当前不在开间内" unless visible.include?(slot)
        raise ArgumentError,'构件参数须为对象' unless patch.is_a?(Hash)
        control=synchronize_control!(definition,slot)
        member=control.definition
        family=member.get_attribute(META,'native_procedure_type')
        before=read_params(member)
        raise ArgumentError,"构件 #{slot} 没有指定参数" unless (patch.keys-before.keys).empty?
        AlmaSketchupMCP.validate_native_family_parameters(family,patch)
        AlmaSketchupMCP.checked_native_generation(member,family,patch) { member.set_procedure_parameters(before.merge(patch)) }
        values=read_params(member)
        raise ArgumentError,"构件 #{slot} 参数回读失败" unless patch.all? { |key,value| values[key]==value }
        explicit=(data(control,'explicit_fields') || []) | patch.keys
        control.set_attribute(DICT,'explicit_fields',JSON.generate(explicit))
      end
    end

    def edit_member(model, root, slot_id)
      path=Array(model.active_path)
      if path.last==root
        path=path[0...-1]
        model.active_path=path.empty? ? nil : path
      end
      raise ArgumentError,'当前开间已锁定' if root.locked? || path.any?(&:locked?)
      raise ArgumentError,'请先将上层共享组件设为唯一' if path.any? { |i| i.definition.instances.size>1 }
      model.start_operation('仅编辑选中装配的构件',true)
      begin
        root.make_unique if root.definition.instances.size>1
        raise ArgumentError,'该定义未保留原结构' unless root.definition.procedural?
        control=synchronize_control!(root.definition,slot_id)
        model.commit_operation
      rescue StandardError
        model.abort_operation
        raise
      end
      model.active_path=path+[root]
      model.selection.clear
      model.selection.add(control)
      UI.show_inspector('EntityInfo')
      control
    end

    def add_menu(menu)
      model=Sketchup.active_model
      picked=model.selection.first if model && model.selection.length==1
      return unless picked.is_a?(Sketchup::ComponentInstance)
      root_type=picked.definition.get_attribute(META,'native_procedure_type')
      if root_type==F::ROOT
        submenu=menu.add_submenu('编辑中式装配构件')
        active_slots=picked.definition.entities.grep(Sketchup::ComponentInstance).map { |i| i.get_attribute(DICT,'slot') }
        (controls(picked.definition).keys & active_slots).each do |id|
          submenu.add_item(id) do
            begin
              raise ArgumentError,'选中装配已改变' unless model==Sketchup.active_model && picked.valid? && model.selection.include?(picked)
              edit_member(model,picked,id)
            rescue StandardError => error
              UI.messagebox(error.message)
            end
          end
        end
      else
        parent=Array(model.active_path).last
        slot=picked.get_attribute(DICT,'slot')
        return unless slot && parent && parent.definition.get_attribute(META,'native_procedure_type')==F::ROOT
        menu.add_item("仅编辑此构件（#{slot}）") do
          begin
            raise ArgumentError,'选中构件已改变' unless model==Sketchup.active_model && parent.valid? && model.selection.include?(picked)
            edit_member(model,parent,slot)
          rescue StandardError => error
            UI.messagebox(error.message)
          end
        end
      end
    end

    def register!
      entries={'root'=>['中式装配',nil]}.merge(F::FAMILIES)
      entries.each do |family,(title,_)|
        id=F.id(family)
        next if AlmaSketchupMCP.native_procedure_family_catalog.key?(id)
        AlmaSketchupMCP.register_native_procedure_family(id:id,version:1,description:title,parameters:F.schema(family),
          control_geometry:'原始装配的稳定构件及本地规则来源',procedure:Family.new(family,title))
      end
    end

    register!
    if defined?(UI) && UI.respond_to?(:add_context_menu_handler) && !@menu
      UI.add_context_menu_handler { |menu| add_menu(menu) }
      @menu=true
    end
  end
end
