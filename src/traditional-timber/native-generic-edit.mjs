import {YF_NATIVE_ROOT,yfNativeRootChange} from './native-yf-dian.mjs';
import {AgentContractError} from '../agent-contract.mjs';
import {buildTraditionalAssemblyRecipe} from './assembly-compiler.mjs';
import {GENERIC_NATIVE_ROOT,genericNativeParameterPlan} from './native-generic.mjs';

function genericRootChange(task,native,request) {
  const old=buildTraditionalAssemblyRecipe(task);
  if(!old.recipe_signature||native.assembly_source_hash!==old.recipe_signature)throw new AgentContractError('MODEL_REVISION_MISMATCH','The stored source does not match the current native assembly.');
  const manual=native.assembly_member_overrides??{}, custom=native.assembly_custom_controls??[];
  const change=genericNativeParameterPlan(task,native.parameters,request,manual,custom);
  const evaluated=buildTraditionalAssemblyRecipe(change.task); // Check every connection and the full geometry budget before exposing the plan.
  if(custom.length){
    const baseline=buildTraditionalAssemblyRecipe(change.previous_task);
    const removed=change.migrations.at(-1)?.removed_member_ids??[];
    const conflicts=custom.filter(id=>{
      const current=baseline.native_slots.find(s=>s.id===id),after=evaluated.native_slots.find(s=>s.id===id);
      return current && (after ? current.geometry_hash!==after.geometry_hash : !removed.includes(id));
    });
    if(conflicts.length)throw new AgentContractError('INVALID_ARGUMENT','Rebuilding these member dimensions would replace their hand-edited control geometry: '+conflicts.join(', '),
      {details:{affected_parts:conflicts,execution_started:false}});
  }
  return {patch:change.patch,migration:request.structure_change ? change.migrations.at(-1) : null};
}

export function genericProposalForObservedRoot(record,request,adoption,rootFamily=GENERIC_NATIVE_ROOT) {
  const roots=(adoption.recursive_index??[]).filter(e=>/^pid:[1-9]\d*$/.test(e.entity_path));
  const candidates=roots.map(e=>({...e,native_procedure:e.native_procedure??adoption.entities?.find(
    top=>String(top.persistent_id)===String(e.persistent_id))?.native_procedure})).filter(e=>e.native_procedure?.procedure_type===rootFamily);
  if(!candidates.length)return null;
  const fail=message=>{throw new AgentContractError('INVALID_ARGUMENT',message);};
  if(!['single','all'].includes(request.scope)||!Array.isArray(request.targets)||!request.targets.length||
    request.scope==='single'&&request.targets.length!==1)fail('The native assembly change must identify the selected source roots.');
  const ops=[],used=new Set(),migrations=[],targetDefs=new Set();
  for(const target of request.targets) {
    const matches=candidates.filter(e=>target.entity_path?target.entity_path===e.entity_path:
      [e.reference,e.id,e.persistent_id].includes(target.target_id));
    if(matches.length!==1||used.has(matches[0].entity_path))fail('Native assembly root selection must resolve exactly once.');
    const e=matches[0],entry=record.entries.find(r=>r.target.entity_path===e.entity_path);
    if(!entry)fail('Native root is absent from this creation source.');
    const change=rootFamily===YF_NATIVE_ROOT ? yfNativeRootChange(entry.source,e.native_procedure,request) :
      genericRootChange(entry.source.task,e.native_procedure,request);
    if(change.migration)migrations.push({...change.migration,entity_path:e.entity_path});
    used.add(e.entity_path);
    // User-selected paths cover this source. Isolate multiple explicit roots
    // individually unless SketchUp can prove the complete definition-wide set.
    if(request.scope==='all'&&targetDefs.has(e.entity_definition_persistent_id))continue;
    targetDefs.add(e.entity_definition_persistent_id);
    ops.push({op:'native_procedure_update',entity_path:e.entity_path,instance_policy:request.scope,
      procedure_type:rootFamily,parameters:change.patch});
  }
  if(request.scope==='all'){
    const missing=candidates.filter(e=>targetDefs.has(e.entity_definition_persistent_id)&&!used.has(e.entity_path));
    if(missing.length)fail('List every instance of the selected native definition when using all.');
    for(const c of candidates.filter(e=>used.has(e.entity_path))){
      const count=c.entity_definition_occurrence_count??c.affected_instance_count;
      if(!Number.isInteger(count)||count>candidates.filter(e=>used.has(e.entity_path)&&e.entity_definition_persistent_id===c.entity_definition_persistent_id).length)
        fail('Cannot enumerate the complete definition-wide set from the current source.');
    }
  }
  return {operations:ops,targets:ops.map(o=>({entity_path:o.entity_path})),migrations,affected_paths:[...used]};
}
