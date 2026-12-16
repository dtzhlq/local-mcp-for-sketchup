import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {SketchUpBridge} from '../src/bridge.mjs';
import {parameterDesignControlContract} from '../src/parameter-design.mjs';
import {createResultEnvelope} from '../src/agent-contract.mjs';
import {createAgentResponsePolicy, presentAgentResultEnvelope} from '../src/agent-response-projection.mjs';

// Eight saved sources reproduce the actual guided-response overflow without
// any native model, save, authorization or geometry claim.
const root=await fs.mkdtemp(path.join(os.tmpdir(),'parameter-source-projection-'));
try {
 const bridge=new SketchUpBridge({agentContract:{rootDir:root},executionPolicy:{allowed_runtimes:['mock'],auto_approve_risks:[]}});
 const ids=Array.from({length:8},(_,i)=>`task_${String(i+1).repeat(8)}-${String(i+1).repeat(4)}-4${String(i+1).repeat(3)}-8${String(i+1).repeat(3)}-${String(i+1).repeat(12)}`);
 const saved=ids.map((id,i)=>({creation_task_id:id,saved_delivery_task_id:'task_99999999-9999-4999-8999-999999999999',roots:[{name:'fixture-root-'+i,target:{entity_path:`pid:${i+1}`}}],baseline_rebind_required:true,current_geometry_rechecked:false,next_action:'Include saved_delivery_task_id with the parameter edit. The server must verify saved bytes, complete current revision and all original subtree fingerprints before rebinding identity.'}));
 for(const limit of [4096,2048]){
  const responsePolicy=createAgentResponsePolicy({trustedPolicy:{max_context_chars:{guided:limit}}});
  const {task}=await bridge.taskStore.createTask({intent:'discover',instruction:'Exercise saved parameter source response limits.',responsePolicy,inputs:{runtime:'mock',topic:'parameter_sources'}});
  const result={kind:'parameter_source_discovery',topic:'parameter_sources',current_model:'fresh_identity_checked',evidence_level:'trusted_creation_source_index',sources:[],saved_source_continuations:structuredClone(saved),geometry_rechecked:false,note:'Only this active document or its verified saved delivery is listed; no filesystem paths are exposed.',source_path:path.join(root,'private.skp')};
  if(limit===2048)result.saved_source_continuations.forEach(s=>s.roots[0].name+='-long-name'.repeat(12));
  const envelope=createResultEnvelope({task,data:result});
  const shown=await presentAgentResultEnvelope({envelope,task,taskStore:bridge.taskStore});
  assert.ok(JSON.stringify(shown).length<=limit);assert.equal(shown.presentation.projected,true);
  assert.equal(shown.result.returned_saved_source_count,8);assert.equal(shown.result.returned_source_count,0);assert.equal(shown.result.geometry_rechecked,false);
  assert.equal(JSON.stringify(shown).includes(root),false);
  if(limit===4096)assert.equal(shown.result.saved_source_continuations[0].roots[0].target.entity_path,'pid:1');
  if(limit===2048)assert.equal(shown.result.saved_source_continuations,undefined,'The smallest fallback must not reuse the overflowing compact list.');
  let handle=shown.presentation.full_result_artifact,offset=0,content='',pages=0;
  while(true){
   const page=await bridge.read_agent_artifact({task_id:task.task_id,handle,offset,max_chars:1500});
   assert.ok(JSON.stringify(page).length<=limit);assert.equal(page.presentation.projected,false);
   const artifact=page.data.artifact;assert.equal(typeof artifact.content,'string');content+=artifact.content;pages++;
   if(artifact.eof)break;
   assert.ok(artifact.next_offset>offset);handle=artifact.handle;offset=artifact.next_offset;assert.ok(pages<1000);
  }
  const full=JSON.parse(content);assert.deepEqual(full.result.saved_source_continuations.map(s=>s.creation_task_id),ids);assert.equal(full.result.geometry_rechecked,false);assert.equal(content.includes(root),false);
  const again=await presentAgentResultEnvelope({envelope,task,taskStore:bridge.taskStore});assert.equal(again.presentation.full_result_artifact,shown.presentation.full_result_artifact);
 }
 // A correctable rejection must stay actionable after the public envelope spills.
 for (const limit of [4096, 2048]) {
  const responsePolicy=createAgentResponsePolicy({trustedPolicy:{max_context_chars:{guided:limit}}});
  const {task:created}=await bridge.taskStore.createTask({intent:'create_model',instruction:'Check bounded native design feedback.',responsePolicy,inputs:{runtime:'mock'}});
  const task=await bridge.taskStore.transition(created.task_id,'awaiting_input',{reason:'fixture_preflight'});
  const token='parameter-correction-'+ 'a'.repeat(64);
  const nextAction={action:'correct_parameter_design',tool:'submit_agent_task_input',task_id:task.task_id,required:['parameter_correction_token','corrected fields','new idempotency_key'],arguments:{task_id:task.task_id,input:{parameter_correction_token:token}}};
  const fields=[{field:'/inputs/parameter_design/affected_scope',message:'Scope must identify the new root only.',expected:{target_id:'new-root',instance_policy:'single'},choices:['single']},
   {field:'/inputs/parameter_design/editable_parameters',message:'Follow Me uses declared source geometry controls.',expected:'nonempty subset',choices:['path','profiles']}];
  const result={kind:'parameter_design_preflight_error',dispatch_state:'not_dispatched',geometry_created:false,native_generated:false,
   field_errors:fields,correction:{token,revision:1,allowed_fields:['parameter_design','code','modeling_mode'],requires_new_idempotency_key:true},control_contract:parameterDesignControlContract('follow_me'),
   diagnostics:'bounded fixture forcing projection '.repeat(400)};
  const envelope=createResultEnvelope({task,data:result,nextAction});
  const shown=await presentAgentResultEnvelope({envelope,task,taskStore:bridge.taskStore});
  assert.ok(JSON.stringify(shown).length<=limit);
  assert.equal(shown.result.correction.token,token);
  if (limit === 4096) assert.equal(shown.result.correction.requires_new_idempotency_key,true);
  assert.equal(shown.result.dispatch_state,'not_dispatched');
  assert.equal(shown.result.geometry_created,false);
  assert.equal(shown.result.native_generated,false);
  assert.equal(shown.result.field_errors[0].field,fields[0].field);
  assert.deepEqual(shown.result.field_errors[0].expected,fields[0].expected);
  assert.ok(shown.result.field_errors[0].message);
  if (limit === 4096) {
   assert.equal(shown.result.correction.revision,1);
   assert.deepEqual(shown.result.correction.allowed_fields,['parameter_design','code','modeling_mode']);
  }
  if (limit === 4096) assert.deepEqual(shown.result.field_errors[0].choices,['single']);
  if (limit === 4096) {
   assert.deepEqual(shown.result.control_contract.follow_me.numeric_parameters,[]);
   assert.deepEqual(shown.result.control_contract.follow_me.source_geometry_controls,['path','profiles']);
   assert.deepEqual(shown.result.control_contract.follow_me.editable_parameters,['path','profiles']);
  }
  assert.equal(shown.next_action.tool,'submit_agent_task_input');
  if (shown.next_action.arguments) assert.equal(shown.next_action.arguments.input.parameter_correction_token,token);
  else assert.ok(shown.next_action.required.includes('input.parameter_correction_token'));
  const page=await bridge.read_agent_artifact({task_id:task.task_id,handle:shown.presentation.full_result_artifact,offset:0,max_chars:1000});
  assert.equal(page.ok,true);
 }
 console.log('Parameter source responses: eight saved sources fit 4096/2048 character envelopes; all IDs and targets survive opaque artifact pagination without geometry or privilege claims.');
}finally{await fs.rm(root,{recursive:true,force:true});}
