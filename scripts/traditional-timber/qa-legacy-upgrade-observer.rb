# frozen_string_literal: true
require 'json'
require 'fileutils'

# Load from the 2027 QA process startup. Its only UI action is selecting the
# first of two named, top-level instances in the task-owned signed delivery.
module AlmaLegacyUpgradeObserver
  extend self

  def material_name(material)
    material && material.name
  end

  def material_rows(definition, inherited, memo)
    key = [definition, inherited]
    return memo[key] if memo.key?(key)
    rows = Hash.new { |h, material| h[material] = [0, 0, 0.0, 0.0] }
    definition.entities.each do |entity|
      next if entity.respond_to?(:hidden?) && entity.hidden?
      case entity
      when Sketchup::Face
        [entity.material || inherited, entity.back_material || inherited].each_with_index do |material, side|
          rows[material][side] += 1
          rows[material][side+2] += entity.area
        end
      when Sketchup::ComponentInstance, Sketchup::Group
        material_rows(entity.definition,entity.material || inherited,memo).each do |material,values|
          4.times { |i| rows[material][i] += values[i] }
        end
      end
    end
    memo[key] = rows
  end

  def read_instance(instance,memo)
    rows = material_rows(instance.definition,instance.material,memo)
    {pid:instance.persistent_id.to_s,transform:instance.transformation.to_a,material:material_name(instance.material),
     layer:instance.layer.name,hidden:instance.hidden?,materials:rows.sort_by { |m,_| [m ? 1 : 0,material_name(m).to_s] }.map do |m, values|
       {material:material_name(m),color:m && [m.color.red,m.color.green,m.color.blue,m.alpha],front_faces:values[0],back_faces:values[1],
        front_area:values[2],back_area:values[3]}
     end}
  end

  def write(path,body)
    temporary = path+'.tmp'
    File.write(temporary,JSON.generate(body))
    File.rename(temporary,path)
  end

  def start_historical(host)
    source=JSON.parse(File.read(File.join(host,'source.json')))
    fixture=File.realpath(source.fetch('fixture'))
    root_pid=source.fetch('root').delete_prefix('pid:').to_i
    UI.start_timer(0.4,true) do
      file=File.join(host,'physical-request.json')
      next unless File.file?(file)
      request=JSON.parse(File.read(file))
      File.delete(file)
      token=request.fetch('request')
      next unless token.match?(/\A[0-9a-f-]{36}\z/)
      result={'request'=>token,'pid'=>Process.pid}
      begin
        model=Sketchup.active_model
        raise 'Unexpected historical QA document' unless model && model.path==fixture && !model.active_path &&
          request['pid']==Process.pid && request['root']==source['root'] && request['fixture']==fixture
        root=model.find_entity_by_persistent_id(root_pid)
        raise 'Historical root not found' unless root.is_a?(Sketchup::ComponentInstance) && root.parent==model
        result['root']=read_instance(root,{})
        family=lambda { |instance| instance.definition.get_attribute('AlmaSketchupMCP','native_procedure_type') }
        result['root_family']=family.call(root)
        sections=root.definition.entities.grep(Sketchup::ComponentInstance)
        result['sections']=sections.map { |item| {'name'=>item.name,'family'=>family.call(item)} }
        selected=root
        frame=sections.find { |item| item.name.end_with?('-frame') && !item.name.end_with?('roof-frame') }
        if source['case']=='historical-frame'
          selected=frame
          sibling=sections.find { |item| item.name.end_with?('-enclosure') }
          raise 'Historical frame or independent enclosure missing' unless selected && sibling
          result['sibling_family']=family.call(sibling)
          result['sibling_digest']=AlmaSketchupMCP.native_procedure_entities_digest(sibling.definition.entities)
          column=frame.definition.entities.grep(Sketchup::ComponentInstance).find { |item| item.name.end_with?('-main-column-0--1') }
          result['frame_column_family']=family.call(column)
        elsif source['case']=='historical-column'
          members=frame.definition.entities.grep(Sketchup::ComponentInstance)
          selected=members.find { |item| item.name.end_with?('-main-column-0--1') }
          sibling=members.find { |item| item.name.end_with?('-main-column-0-1') }
          raise 'Named historical column or unchanged sibling is missing' unless selected && sibling
          result['sibling_family']=family.call(sibling)
          result['sibling_digest']=AlmaSketchupMCP.native_procedure_entities_digest(sibling.definition.entities)
        end
        result['selected_family']=family.call(selected)
        result['selected_parameters']=selected.definition.get_procedure_parameters.transform_keys(&:to_s) if selected.definition.procedural?
      rescue StandardError=>error
        result['error']=error.full_message
      end
      write(File.join(host,"physical-#{token}.json"),result)
    end
  end

  def start(host_directory,handoff_directory,family='generic')
    raise '2027 QA host required' unless Sketchup.version.split('.').first=='27'
    host = File.realpath(host_directory)
    store = File.join(File.realpath(handoff_directory),family)
    raise 'Unknown family' unless %w[generic yf yf-compact].include?(family)
    manifest = JSON.parse(File.read(File.join(store,'handoff.json')))
    task_id = manifest.fetch('delivery_task_id')
    raise 'Invalid saved delivery' unless task_id.match?(/\Atask_[0-9a-f-]+\z/)
    fixture = File.realpath(File.join(store,'tasks','model-deliveries-v1',task_id,'model.skp'))
    raise 'Unexpected signed delivery path' unless fixture==manifest.fetch('file_path')
    paths = manifest.fetch('paths')
    raise 'Expected two identified root instances' unless paths.size==2 && paths.uniq.size==2 && paths.all? { |p| p.match?(/\Apid:[1-9]\d*\z/) }
    write(File.join(host,'legacy-upgrade-observer.json'),{pid:Process.pid})
    UI.start_timer(0.35,true) do
      file = File.join(host,'legacy-upgrade-request.json')
      next unless File.file?(file)
      request=nil
      begin
        request=JSON.parse(File.read(file))
        File.delete(file)
        token=request.fetch('request')
        raise 'Invalid QA observation token' unless token.match?(/\A[0-9a-f-]{36}\z/)
        result_file=File.join(host,"legacy-upgrade-#{token}.json")
        result={request:token,pid:Process.pid,fixture:fixture}
        model=Sketchup.active_model
        raise 'Different QA document or process' unless request['pid']==Process.pid && request['fixture']==fixture &&
          model && model.path==fixture && !model.active_path && request['paths']==paths
        instances=paths.map { |p| model.find_entity_by_persistent_id(p.delete_prefix('pid:').to_i) }
        raise 'Root instance not found in active model' unless instances.all? { |i| i.is_a?(Sketchup::ComponentInstance) && i.parent==model }
        if [true,'peer'].include?(request.fetch('select'))
          model.selection.clear
          model.selection.add(request['select']=='peer' ? instances.last : instances.first)
        end
        memo={}
        selected=model.selection.to_a
        result[:selected_pid]=selected.first.persistent_id.to_s if selected.size==1
        result[:instances]=instances.map { |instance| read_instance(instance,memo) }
        write(result_file,result)
      rescue StandardError => error
        write(result_file,result.merge(error:error.full_message)) if result_file && result
      end
    end
  end
end
