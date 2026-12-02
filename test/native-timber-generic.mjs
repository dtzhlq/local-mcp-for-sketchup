import assert from 'node:assert/strict';
import {sha256Canonical} from '../src/agent-contract.mjs';
import {existingModelEditExecutionTargetValidationPolicy,verifyAssemblyReplacementReadback} from '../src/existing-model-editing.mjs';
import {genericProposalForObservedRoot} from '../src/traditional-timber/native-generic-edit.mjs';
import {calculateTimberRecipe} from '../src/traditional-timber/native-rule-worker.mjs';
import {buildTraditionalAssemblyRecipe} from '../src/traditional-timber/assembly-compiler.mjs';
import {straightCorridorTask,houseUnitTask} from '../src/traditional-timber/examples.mjs';
import {genericNativeParameterPlan,attachGenericSourceToCreation,nativeGenericSupported,GENERIC_NATIVE_FAMILIES,GENERIC_NATIVE_ROOT} from '../src/traditional-timber/native-generic.mjs';
import {compileModelAccessibilityTask} from '../src/model-accessibility-tasks.mjs';
import {prepareTaskOwnedCreationDsl} from '../src/agent-dsl-policy.mjs';

const task=houseUnitTask('native-rule-test');
task.assembly.assemblies.push({id:'seat',family:'bracket_or_seat',parameters:{type:'simple_seat'}},
  {id:'side-bench',family:'rail_seat',parameters:{type:'seat'}},
  {id:'single-beam',family:'beam_purlin',parameters:{start_mm:[0,0,0],end_mm:[1000,0,0]}},
  {id:'plinth',family:'site_piece',parameters:{type:'plinth',height_mm:100}},
  {id:'detail',family:'explicit_geometry',shape:{primitive:'box',parameters:{size:[120,120,80],origin:[0,0,0]}}});
const source=t=>({kind:t.kind,id:t.id,parameters:t.parameters,assembly:t.assembly});
const calc=(t,edits)=>calculateTimberRecipe({...source(t),...(edits?{generic_edits:edits}:{})});
const orig=calc(task);
const corridor=calc(straightCorridorTask('native-corridor'));
assert.equal(new Set([...orig.native_slots,...corridor.native_slots].map(s=>s.family)).size,11);
assert.deepEqual(orig.parts,buildTraditionalAssemblyRecipe(source(task)).parts);
const slot=(r,id)=>r.native_slots.find(x=>x.id===id);
const local=calc(task,{members:{window:{bars:9},seat:{height_mm:90}}});
assert.equal(slot(local,'window').parameters.bars,9);
assert.notEqual(slot(local,'seat').geometry_hash,slot(orig,'seat').geometry_hash);
assert.equal(slot(local,'frame').geometry_hash,slot(orig,'frame').geometry_hash);
const changed=calc(task,{design:{bay_lengths_mm:[4200,3000]},members:{window:{bars:9},seat:{height_mm:90}}});
assert.equal(slot(local,'window').geometry_hash,slot(changed,'window').geometry_hash);
assert.notEqual(slot(local,'frame').geometry_hash,slot(changed,'frame').geometry_hash);
assert.notEqual(slot(local,'roof').geometry_hash,slot(changed,'roof').geometry_hash);
const eave=calc(task,{members:{eave:{rafter_height_mm:140}}});
assert.equal(slot(eave,'roof').parameters.rafter_height_mm,140);
assert.notEqual(slot(eave,'eave').geometry_hash,slot(orig,'eave').geometry_hash);
assert.throws(()=>calc(task,{members:{roof:{rafter_height_mm:150},eave:{rafter_height_mm:140}}}),/Conflicting/);
const roofOverride=calc(task,{members:{roof:{rise_mm:1000}}});
assert.equal(slot(roofOverride,'roof').parameters.rise_mm,1000);
const shape=calc(task,{members:{detail:{shape_json:JSON.stringify({primitive:'box',parameters:{size:[240,120,80],origin:[0,0,0]}})}}});
assert.notEqual(slot(shape,'detail').geometry_hash,slot(orig,'detail').geometry_hash);
assert.throws(()=>calc(task,{design:{bay_lengths_mm:[8000]}}),/insert or remove/);
const ct=straightCorridorTask('topology');
ct.assembly.assemblies.push({id:'window-2',family:'joinery_panel',parameters:{type:'lattice',segment_id:'run',bay_index:2,bars:6}});
const advanced=calc(ct,{topology:[{operation:'insert_bay',segment_id:'run',bay_index:1,length_mm:2000}],members:{'window-2':{bars:9}}});
assert.equal(advanced.native_migrations[0].migrated_bindings.find(a=>a.assembly_id==='window-2').after_bay_index,3);
assert.equal(slot(advanced,'window-2').parameters.bars,9);
assert.throws(()=>calc(ct,{topology:[{operation:'remove_bay',segment_id:'run',bay_index:2}]}),e=>e.details.affected_parts[0].id==='window-2');
const host={native_procedures:{api_available:true,registered_families:[GENERIC_NATIVE_ROOT,...GENERIC_NATIVE_FAMILIES].map(id=>({id,version:1}))}};
assert.ok(nativeGenericSupported(host,task));assert.ok(!nativeGenericSupported({},task));
const compiled=compileModelAccessibilityTask(ct);
attachGenericSourceToCreation(compiled,ct);
const scoped=prepareTaskOwnedCreationDsl(compiled.inputs.code,{taskId:'task_ae'});
const projection=scoped.document.operations.find(x=>x.native_timber_assembly);
assert.equal(projection.native_timber_assembly.id,ct.id);assert.equal(projection.native_timber_materials.Detail_Oak,scoped.material_map.Detail_Oak);
console.log('Eleven generic native rule families, fixed source parity, isolated overrides, roof coupling, stable bay remapping and scoped creation passed.');

const mixed=calc(task,{topology:[{operation:'insert_bay',segment_id:'grid',bay_index:1,length_mm:3100}],members:{window:{bars:9}}});
assert.equal(slot(mixed,'window').parameters.bars,9);
assert.deepEqual(slot(mixed,'window').placement,slot(local,'window').placement);
const before=calc(ct);
const request={scope:'single',targets:[{entity_path:'pid:1'}],structure_change:{operation:'insert_bay',segment_id:'run',bay_index:0,length_mm:2000}};
const adoption={recursive_index:[{entity_path:'pid:1',persistent_id:'1',entity_definition_persistent_id:'5',native_procedure:{
  procedure_type:GENERIC_NATIVE_ROOT,parameters:{bay_lengths:'[3000,3000,3000,3000]',depth_mm:2000,rise_mm:650,column_height_mm:2800,project_parameters:'{"eave_mm":450}',topology_changes:'[]'},
  assembly_source_hash:before.recipe_signature,assembly_member_overrides:{'window-2':{bars:9}}
}}]};
const bound={entries:[{target:{entity_path:'pid:1'},source:{task:ct}}]};
const edit=genericProposalForObservedRoot(bound,request,adoption);
assert.equal(edit.operations[0].op,'native_procedure_update');assert.equal(JSON.parse(edit.operations[0].parameters.topology_changes)[0].length_mm,2000);
assert.equal(edit.migrations[0].migrated_bindings.find(p=>p.assembly_id==='window-2').after_bay_index,3);
adoption.recursive_index[0].native_procedure.assembly_source_hash='changed';
assert.throws(()=>genericProposalForObservedRoot(bound,request,adoption),/does not match/);

const assembly=straightCorridorTask('panel-bays');
assembly.parameters.bay_lengths_mm=[3100,2800];
let observed={bay_lengths:'[4200,2800]',depth_mm:2000,column_height_mm:2800,rise_mm:650,project_parameters:'{"eave_mm":450}',topology_changes:'[]'};
for(const [change,expected] of [
  [{operation:'insert_bay',segment_id:'run',bay_index:0,length_mm:2000},[2000,4200,2800]],
  [{operation:'remove_bay',segment_id:'run',bay_index:2},[2000,4200]]
]){
  const plan=genericNativeParameterPlan(assembly,observed,{structure_change:change});
  observed={...observed,...plan.patch};
  assert.deepEqual(JSON.parse(observed.bay_lengths),expected);
  assert.deepEqual(plan.task.parameters.bay_lengths_mm,expected);
  const offline=calc(assembly,{design:{bay_lengths_mm:expected},topology:JSON.parse(observed.topology_changes)});
  assert.equal(offline.native_slots.find(p=>p.family==='path_frame').geometry_hash,slot(calc(plan.task),'frame').geometry_hash);
}

const plan={runtime:'queue',targets:[{entity_path:'pid:2'}],dsl_document:{operations:[{
  op:'native_procedure_update',entity_path:'pid:2',procedure_type:GENERIC_NATIVE_ROOT,instance_policy:'single',parameters:{bay_lengths:'[4200,3000]'}
}]},target_validation:{mode:'assembly_merkle',complete:true,truncated:false,projection_version:'assembly-merkle.v2',recursive_root_paths:['pid:2']}};
const committed={assembly_scope_baseline:{},assembly_root_placement_baseline:{'pid:2':sha256Canonical({transform:null,transformation:null,world_transform:null})}};
const projected={assembly_projection_complete:true,recursive_index:[{entity_path:'pid:2',persistent_id:'2'}],
  entities:[{persistent_id:'2',native_procedure:{mutable:true,procedure_type:GENERIC_NATIVE_ROOT,parameters:{bay_lengths:'[4200, 3000]'}}}]};
assert.equal(existingModelEditExecutionTargetValidationPolicy(plan).source,'hash_bound_root_procedure_update');
assert.ok(verifyAssemblyReplacementReadback(committed,projected,plan));
projected.entities[0].native_procedure.parameters.bay_lengths='[3000,3000]';
assert.throws(()=>verifyAssemblyReplacementReadback(committed,projected,plan),/reviewed native procedure/);
plan.dsl_document.operations[0].instance_policy='all';
assert.throws(()=>existingModelEditExecutionTargetValidationPolicy(plan),/bounded root/);

// Delete a real supported bay containing a locally edited window and an
// individually authored column seat. The adjacent window stays on its bay.
const attached=straightCorridorTask('policy');
attached.parameters.bay_lengths_mm=[4200,3000,2600];
attached.parameters.pane_height_mm=1200;
attached.assembly.parameter_bindings.pane={height_mm:'pane_height_mm'};
attached.assembly.assemblies.push(
  {id:'pane',family:'joinery_panel',parameters:{type:'lattice',segment_id:'run',bay_index:1}},
  {id:'neighbor',family:'joinery_panel',parameters:{type:'lattice',segment_id:'run',bay_index:2}},
  {id:'head',family:'bracket_or_seat',parameters:{type:'simple_seat',segment_id:'run',station_index:2,side:1}},
  {id:'seats',family:'bracket_or_seat',parameters:{type:'simple_seat'}});
const custom={pane:{bars:9},head:{height_mm:96},seats:{width_mm:270},neighbor:{bars:7}};
const current={bay_lengths:'[4200,3000,2600]',depth_mm:2000,column_height_mm:2800,rise_mm:650,
  project_parameters:'{"eave_mm":450,"pane_height_mm":1200}',topology_changes:'[]'};
const remove={operation:'remove_bay',segment_id:'run',bay_index:1};
assert.throws(()=>genericNativeParameterPlan(attached,current,{structure_change:remove},custom),e=>{
  assert.deepEqual(e.details.affected_parts.map(p=>[p.id,p.local_overrides]),[['pane',{bars:9}],['head',{height_mm:96}]]);
  assert.deepEqual(e.details.other_effects[0].retained_overrides,{width_mm:270});return true;
});
const chosen={...remove,member_actions:{pane:{action:'relocate',to_bay_index:0},head:{action:'relocate',to_station_index:1}}};
const decision=genericNativeParameterPlan(attached,current,{structure_change:chosen},custom);
const evaluated=calc(attached,{design:{bay_lengths_mm:JSON.parse(decision.patch.bay_lengths)},topology:[chosen],members:custom});
const initial=calc(attached,{members:custom});
const points=(recipe,prefix)=>recipe.parts.filter(p=>p.id.startsWith('policy-'+prefix+'-')&&p.shape?.parameters.vertices).flatMap(p=>p.shape.parameters.vertices);
const extent=(recipe,name,axis)=>{const v=points(recipe,name).map(p=>p[axis]);assert.ok(v.length>0);return [Math.min(...v),Math.max(...v)];};
assert.equal(slot(evaluated,'pane').parameters.bars,9);
assert.equal(slot(evaluated,'pane').placement.origin[0],80);
assert.deepEqual(extent(evaluated,'head',0),[4080,4320]);
assert.deepEqual(extent(evaluated,'head',2),[2704,2800]);
assert.equal(slot(evaluated,'neighbor').placement.origin[0]-slot(initial,'neighbor').placement.origin[0],-3000);
assert.equal(slot(evaluated,'neighbor').geometry_hash,slot(initial,'neighbor').geometry_hash);
for(const member of ['roof','eave','seat']){
  const [oldMin,oldMax]=extent(initial,member,0),[newMin,newMax]=extent(evaluated,member,0);
  assert.ok(Math.abs(oldMin-newMin)<0.001 && Math.abs(oldMax-newMax-3000)<0.001,member);
}
assert.throws(()=>genericNativeParameterPlan(attached,current,{structure_change:{...chosen,member_actions:{...chosen.member_actions,pane:{action:'relocate',to_bay_index:1}}}},custom),/overlap/);
const explicitRemoval={...remove,member_actions:{pane:{action:'remove'},head:{action:'remove'}}};
const dropped=genericNativeParameterPlan(attached,current,{structure_change:explicitRemoval},custom);
assert.deepEqual(dropped.migrations.at(-1).removed_member_ids,['pane','head']);
const afterOtherInsert=calc(attached,{topology:[explicitRemoval,{operation:'insert_bay',segment_id:'run',bay_index:0,length_mm:2000}],members:custom});
assert.equal(slot(afterOtherInsert,'head'),undefined);assert.equal(slot(afterOtherInsert,'pane'),undefined);
assert.equal(slot(afterOtherInsert,'neighbor').parameters.bars,7);

const customSource={entries:[{target:{entity_path:'pid:31'},source:{task:attached}}]};
const customAdoption={recursive_index:[{entity_path:'pid:31',persistent_id:'31',native_procedure:{
  procedure_type:GENERIC_NATIVE_ROOT,assembly_source_hash:calc(attached).recipe_signature,parameters:current,
  assembly_member_overrides:custom,assembly_custom_controls:['pane']
}}]};
const customRequest=c=>({scope:'single',targets:[{entity_path:'pid:31'}],structure_change:c});
assert.throws(()=>genericProposalForObservedRoot(customSource,customRequest(remove),customAdoption),
  e=>e.details.affected_parts.find(p=>p.id==='pane').custom_control_geometry===true);
assert.throws(()=>genericProposalForObservedRoot(customSource,customRequest(chosen),customAdoption),/hand-edited control geometry: pane/);
assert.ok(genericProposalForObservedRoot(customSource,customRequest(explicitRemoval),customAdoption).migrations[0].removed_member_ids.includes('pane'));

const {spawnSync}=await import('node:child_process');
const {fileURLToPath}=await import('node:url');
const {cornerCorridorTask,squarePavilionTask}=await import('../src/traditional-timber/examples.mjs');
for(const plan of [cornerCorridorTask('corner-linear'),squarePavilionTask('pavilion-linear')]){
  assert.deepEqual(buildTraditionalAssemblyRecipe(plan).native_linear_members,{});
}
const regularRoofs=[];
for(const [angle,kind,eave] of [[0,'gable',450],[180,'gable',400],[90,'flat',0]]) {
  const plan=straightCorridorTask('linear-test');
  plan.parameters.bay_lengths_mm=[2400,3300];plan.parameters.eave_mm=eave;
  plan.assembly.layout.segments[0].direction_deg=angle;
  const roofParams=plan.assembly.assemblies.find(m=>m.family==='roof_unit').parameters;
  roofParams.type=kind;if(!eave)roofParams.eave_lift_mm=0;
  const recipe=buildTraditionalAssemblyRecipe(plan),specs=recipe.native_linear_members;
  const ids=new Set([...Object.keys(specs),...Object.values(specs).map(s=>s.geometry_id)]);
  regularRoofs.push({native_linear_members:specs,parts:recipe.parts.filter(p=>ids.has(p.id))});
}
const linearProbe=spawnSync('ruby',[fileURLToPath(new URL('ruby/timber_linear_recipe_probe.rb',import.meta.url))],{
  input:JSON.stringify(regularRoofs),encoding:'utf8'
});
assert.equal(linearProbe.status,0,linearProbe.stderr);process.stdout.write(linearProbe.stdout);
