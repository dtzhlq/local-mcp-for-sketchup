import assert from 'node:assert/strict';
import {prepareAgentGatewayCreationDsl} from '../src/agent-dsl-policy.mjs';
import {assertNativeProcedureRuntime} from '../src/native-procedures.mjs';
import {timberBayCreationExample,TIMBER_BAY_FAMILIES} from '../src/traditional-timber/native-bay.mjs';
import {nativeUpgradeForMember} from '../src/traditional-timber/native-upgrade.mjs';
import {houseUnitTask} from '../src/traditional-timber/examples.mjs';
import {traditionalAssemblyRuleBinding,TRADITIONAL_RENDER_VERSION} from '../src/traditional-timber/assembly-plan.mjs';
import {planTraditionalBayStructureChange} from '../src/traditional-timber/structure-edit.mjs';

const code=timberBayCreationExample().arguments.inputs.code;
const {document}=prepareAgentGatewayCreationDsl(code,{intent:'create_model'});
assert.equal(document.operations[0].op,'native_timber_bay');
const caps={supported_operations:['native_timber_bay'],native_procedures:{api_available:true,
  registered_families:TIMBER_BAY_FAMILIES.map(id=>({id,version:1}))}};
assertNativeProcedureRuntime(document,'queue',caps);
for(const [runtime,cap] of [['mock',caps],['queue',{}],['queue',{...caps,supported_operations:[]}],['queue',{...caps,native_procedures:{api_available:true,registered_families:[]}}]]){
  assert.throws(()=>assertNativeProcedureRuntime(document,runtime,cap),/two registered/);
}

const task=houseUnitTask('test-house'),record={material_map:{Detail_Oak:'source-oak'}};
const source={kind:'common_task',task,rule_binding:traditionalAssemblyRuleBinding(),rendering_version:TRADITIONAL_RENDER_VERSION};
const entry={target:{entity_path:'pid:1'},identity_map:{'test-house-window':'physical-window'},definition_map:{'PG2_test-house-window':'original-window'}};
const target={node_type:'occurrence',entity_type:'component_instance',parent_entity_path:'pid:1',entity_path:'pid:1.12',reference:'physical-window',entity_definition_name:'original-window'};
const other={...target,parent_entity_path:'pid:2',entity_path:'pid:2.12'};
const graph={nodes:[other,target]};
const proposed=nativeUpgradeForMember(source,record,entry,'window',graph);
assert.equal(proposed.operation.entity_path,'pid:1.12');assert.equal(proposed.operation.instance_policy,'single');
assert.deepEqual(proposed.operation.parameters,{width_mm:1800,height_mm:1300,bars:5,frame_width_mm:55,panel_depth_mm:70,base_mm:850,material_name:'source-oak'});
const migration=proposed.member.conversion;
assert.equal(migration.instance_policy,'single');
assert.deepEqual(migration.parameter_sources.find(p=>p.parameter==='bars'),
  {parameter:'bars',value:5,unit:'count',source:'assembly_parameter',source_key:'bars'});
assert.equal(migration.parameter_sources.find(p=>p.parameter==='panel_depth_mm').source,'render_rule_default');
assert.equal(migration.parameter_sources.find(p=>p.parameter==='material_name').source,'existing_material');
assert.throws(()=>nativeUpgradeForMember(source,record,entry,'board-door',graph),/No native conversion/);
assert.throws(()=>nativeUpgradeForMember(source,record,entry,'window',{nodes:[other]}),/original member/);
assert.throws(()=>nativeUpgradeForMember(source,{material_map:{}},entry,'window',graph),/material binding/);
assert.throws(()=>nativeUpgradeForMember({...source,rule_binding:{}},record,entry,'window',graph),/Stored assembly rules/);

const bound=structuredClone(task);
bound.assembly.assemblies=bound.assembly.assemblies.filter(p=>!['board-door','window'].includes(p.id));
bound.assembly.assemblies.push({id:'window-1',family:'joinery_panel',parameters:{type:'lattice',segment_id:'grid',bay_index:1,bars:8}});
assert.throws(()=>planTraditionalBayStructureChange(bound,{operation:'remove_bay',segment_id:'grid',bay_index:1}),
  error=>error.details?.affected_parts?.some(p=>p.id==='window-1')&&error.details.affected_parts.some(p=>p.id==='window-wall'));
const inserted=planTraditionalBayStructureChange(bound,{operation:'insert_bay',segment_id:'grid',bay_index:0,length_mm:2000});
const w=inserted.task.assembly.assemblies.find(p=>p.id==='window-1');
assert.equal(w.parameters.bars,8);assert.equal(w.parameters.bay_index,2);
console.log('Native bay creation, schema gating, source-bound window conversion and stable bay member migration passed.');
