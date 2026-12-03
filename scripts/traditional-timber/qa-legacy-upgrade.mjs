import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { SketchUpBridge } from '../../src/bridge.mjs';
import { QueueRuntime } from '../../src/queue-runtime.mjs';
import { straightCorridorTask } from '../../src/traditional-timber/examples.mjs';
import { registerTimberRuntime } from '../../src/traditional-timber/native-rule-runtime.mjs';
import { readVerifiedModelAccessibilitySavedReceipt } from '../../src/model-accessibility-delivery.mjs';
import { compileModelAccessibilityTask } from '../../src/model-accessibility-tasks.mjs';

const usage = 'node scripts/traditional-timber/qa-legacy-upgrade.mjs 2026|2027 HOST_DIRECTORY HANDOFF_DIRECTORY generic|yf|yf-compact [member]';
const [stage, hostArg, handoffArg, requestedFamily, mode] = process.argv.slice(2);
assert(mode===undefined || stage==='2027' && mode==='member',usage);
const selectedMember=mode==='member';
const family = (stage==='--check' ? hostArg : requestedFamily) || 'generic';
if (stage === '--help') { console.log(usage);process.exit(0); }
assert(['2026','2027','--check'].includes(stage) && ['generic','yf','yf-compact'].includes(family), usage);
const task = family === 'generic' ? straightCorridorTask('qa-legacy-corridor') :
  {version:1,kind:'traditional_timber',id:'qa-legacy-dian',units:'mm',parameters:{chi_mm:300,tile_detail:'surface'}};
delete task.placement;
if (family === 'generic') task.parameters.bay_lengths_mm=[3000,3000];
if (family === 'yf-compact') {
  // Five bays and seven complete assemblies, using only parameters already
  // accepted by the earlier renderer. Both instances share one definition.
  Object.assign(task.parameters, {middle_bay_chi:18, side_bay_chi:13, step_chi:4,
    subsidiary_width_chi:6, window_width_chi:10});
}
task.instances=[{id:'qa-selected',origin_mm:[320,540,40],rotation_z_deg:0},
  {id:'qa-peer',origin_mm:[family==='generic'?22000:90000,3100,120],rotation_z_deg:90}];
const change = family==='generic'?{column_height_mm:3100}:{chi_mm:312};
const chosenMember=selectedMember?(family==='generic'?'eave':'frame'):'@root';
const procedureType = selectedMember ? (family==='generic'?'alma.timber.generic.eave_unit':'alma.timber.yf_dian.assembly.frame') : family==='generic'?'alma.timber.assembly':'alma.timber.yf_dian.hall';
if (stage==='--check') {
  const {bundle}=compileModelAccessibilityTask(task);
  assert.equal(bundle.part_graph.roots.length,2);
  assert.equal(new Set(bundle.part_graph.roots.map(root=>root.part_id)).size,1);
  console.log(JSON.stringify({family,parameters:task.parameters,instances:task.instances,changes:change,procedure:procedureType}));process.exit(0);
}
assert(hostArg && handoffArg,usage);
const host=await fs.realpath(hostArg);
await fs.mkdir(handoffArg,{recursive:true,mode:0o700});
const transfer=await fs.realpath(handoffArg), run=path.join(transfer,family);
await fs.mkdir(run,{recursive:true,mode:0o700});
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
let sessionSuffix='';
const stageFile = key => {
  const filename=key.replace(/^2027-(?!result$|preview-report$)/,'2027-'+sessionSuffix);
  return path.join(run,(selectedMember?filename.replace(/^2027-/,'2027-member-'):filename)+'.json');
};
const get=async key=>read(stageFile(key)).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
async function put(key,value) {
  const file=stageFile(key),temp=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});await fs.rename(temp,file);
}
const handoff=await get('handoff');
const fixture=stage==='2026'?path.join(host,'fixture.skp'):handoff?.file_path;
assert.ok(fixture,'First run 2026 to deliver the signed model.');
const ready=await read(path.join(host,'ready.json')),startup=await read(path.join(host,'startup.json'));
const state=path.join(host,'state');
assert.equal(ready.state,state);assert.equal(ready.path,fixture);assert.equal(ready.version.split('.')[0],stage.slice(-2));
assert(Number.isInteger(startup.pid)&&startup.pid>1);
assert.equal(startup.version?.split('.')[0],ready.version.split('.')[0]);
if(stage==='2027')sessionSuffix=startup.pid+(selectedMember?'-member-':'-');
assert.equal(await fs.realpath(fixture),fixture);
const auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;
assert(auth?.trim(),'Set SKETCHUP_QA_AUTHORIZATION_REF to the authorization for these isolated development documents.');
const timeoutMs=600000;
const queue=new QueueRuntime({queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations'),timeoutMs});
const bridge=new SketchUpBridge({queueRuntime:queue,agentContract:{rootDir:path.join(run,'tasks')},
  approval:{stateDir:path.join(run,'approval')},sessionContract:{stateDir:path.join(run,'sessions')},
  executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true,allow_direct_expert_queue_mutation:false,auto_approve_risks:[],
    development_model_auto_approval:{enabled:true,authorization_ref:auth,allowed_roots:[path.dirname(fixture)],allowed_risks:['S1','S2','S3'],max_affected_instances:16,allow_save_model:false}}});
const opts={runtime:'queue',timeoutMs};
const activePath=(await bridge.get_model_info(opts)).source_path;
const activeDelivery=stage==='2026' && path.basename(activePath||'')==='model.skp' &&
  path.dirname(path.dirname(activePath))===path.join(run,'tasks','model-deliveries-v1');
assert(activePath===fixture || activeDelivery,'Unexpected active document '+activePath);
const caps=(await bridge.get_capabilities(opts)).runtime;
assert.equal(caps.compatibility?.ok,true,JSON.stringify(caps.compatibility));
assert.equal(caps.plugin?.sketchup_version?.split('.')[0],stage.slice(-2));
const privateTask=id=>bridge.taskStore.getTask(id,{includePrivate:true});
const connect=async()=>{
  const r=await bridge.start_agent_task({intent:'discover',instruction:'Connect to this isolated legacy upgrade fixture.',inputs:{runtime:'queue',topic:'connect',timeout_ms:timeoutMs}});
  assert.equal(r.task_state,'completed',JSON.stringify(r.error));return r.task_id;
};
// Persist the actual original request before dispatch. A repeated run reuses its
// idempotency key and connection reference even after a lost client response.
async function start(name,intent,inputs,connection=false) {
  const label=stage+'-'+name;
  let result=await get(label+'-response');
  if(!result?.task_id){
    let request=await get(label+'-request');
    if(!request){request={intent,instruction:'Verify the isolated '+family+' legacy workflow: '+name,
      idempotency_key:'timber-cross-version-'+family+'-'+sessionSuffix+label,
      inputs:{runtime:'queue',timeout_ms:timeoutMs,...inputs,...(connection?{connection_task_id:await connect()}:{})}};await put(label+'-request',request);}
    result=await bridge.start_agent_task(request);await put(label+'-response',result);
  }
  assert(result.task_id,JSON.stringify(result.error??result));
  return privateTask(result.task_id);
}
async function apply(name,record){
  for(let i=0;i<4 && record.state!=='completed';i++){
    if(['failed','blocked','cancelled'].includes(record.state))break;
    const child=record.private?.parameter_execution?.reviewed_task_id;
    const childState=child ? await privateTask(child) : null;
    if(childState?.state==='awaiting_input' && childState.last_error?.code==='HANDSHAKE_MODEL_REVISION_MISMATCH') {
      const recovered=await bridge.resume_agent_task({task_id:record.task_id});
      await put(stage+'-'+name+'-staged-handshake-recovery',recovered);
      record=await privateTask(record.task_id);
      assert.equal((await privateTask(child)).state,'approved',JSON.stringify(record.last_error));
      continue;
    }
    if(record.state==='awaiting_review' && (child ? (await privateTask(child)).state!=='approved' : !record.inputs?.parameter_edit))break;
    const phase=record.private?.parameter_execution?.phase||record.state;
    const reviewedHash=record.private?.parameter_execution?.reviewed_plan_hash;
    const key=stage+'-'+name+'-'+phase+(reviewedHash?'-'+reviewedHash.slice(-12):'');
    let request=await get(key+'-submit');
    if(!request){request={task_id:record.task_id,idempotency_key:'timber-cross-version-'+family+'-'+sessionSuffix+key,input:{connection_task_id:await connect()}};await put(key+'-submit',request);}
    const r=await bridge.submit_agent_task_input(request);await put(key+'-result',r);
    const next=await privateTask(record.task_id);
    if(next.state===record.state && next.private?.parameter_execution?.phase===record.private?.parameter_execution?.phase) {record=next;break;}
    record=next;
  }
  complete(name,record);return record;
}
function complete(name,record){
  assert.equal(record.state,'completed',JSON.stringify({step:name,task_id:record.task_id,state:record.state,error:record.last_error,
    next_action:record.next_action,quality:record.result?.quality?.remaining},null,2));
}
function sourceRoots(record){
  const entries=record.private?.creation?.parameter_source?.entries;
  assert.equal(entries?.length,2,'Expected trusted immediate creation sources for both instances');
  return task.instances.map(({id})=>{
    const entry=entries.find(e=>e.logical_instance_id===id);assert(entry,'Missing captured instance '+id);
    assert.match(entry.target.entity_path,/^pid:[1-9]\d*$/);return entry.target.entity_path;
  });
}
async function rows(paths){
  const a=await bridge.adopt_open_model({...opts,read_only:true,recursive:true,recursive_roots:paths,recursive_limit:5000,assembly_projection:true});
  assert.equal(a.assembly_projection_complete,true);
  return {revision:a.model_revision,provenance:{pre_desktop_revision:a.pre_desktop_revision??null,
    model_modified:a.model_modified,saved_file_guid:a.saved_file_guid??null,model_guid:a.model_identity?.model_guid,
    host_major:a.sketchup_api_major??null,geometry_digest:a.model_geometry_digest??null},roots:paths.map(p=>{
    const r=a.recursive_index.find(row=>row.entity_path===p);assert(r,'Missing root '+p);
    return {path:p,definition:r.entity_definition_persistent_id,definition_name:r.entity_definition_name,
      digest:r.geometry_summary?.subtree_digest,transform:r.world_transform,material:r.material??null,tag:r.tag??null,visible:r.visible!==false,
      bounds:r.bounding_box,procedure:r.native_procedure?.procedure_type??null,parameters:r.native_procedure?.parameters??null};
  })};
}
function shared(pair){
  const [a,b]=pair.roots;assert(a.definition && a.digest);assert.equal(a.definition,b.definition);
  assert.deepEqual(a.digest,b.digest);assert.equal(a.procedure,null);assert.equal(b.procedure,null);
  assert(Array.isArray(a.transform)&&Array.isArray(b.transform));assert.notDeepEqual(a.transform,b.transform);
}
if(stage==='2026'){
  assert.notEqual(caps.native_procedures?.api_available,true);
  if(handoff){const receipt=await readVerifiedModelAccessibilitySavedReceipt({taskStore:bridge.taskStore,deliveryTaskId:handoff.delivery_task_id});
    assert.equal(receipt.file_path,handoff.file_path);console.log(receipt.file_path);process.exit(0);}
  if(activeDelivery){
    const created=await get('2026-create-response'),modified=await get('2026-modify-response'),verified=await get('2026-verify-response');
    assert(created && modified && verified,'This delivery must belong to this run.');
    const deliveryId=path.basename(path.dirname(activePath));
    const proof=await readVerifiedModelAccessibilitySavedReceipt({taskStore:bridge.taskStore,deliveryTaskId:deliveryId});
    const original=await privateTask(created.task_id);
    assert.equal(proof.file_path,activePath);assert.equal(proof.source_task_id,verified.task_id);
    const delivery=await privateTask(deliveryId);complete('deliver',delivery);
    assert.equal(delivery.result.parameter_source_discovery?.available,true,JSON.stringify(delivery.result.parameter_source_discovery));
    assert.equal(proof.parameter_binding?.creation_task_id,original.task_id);
    assert.equal(proof.parameter_binding.source_record_hash,original.private.creation.parameter_source.source_record_hash);
    await put('handoff',{version:1,kind:family,file_path:proof.file_path,file:proof.file,source_record_hash:proof.parameter_binding.source_record_hash,
      creation_task_id:original.task_id,parameter_task_id:modified.task_id,delivery_task_id:deliveryId,source_revision:proof.post_save_revision,
      paths:sourceRoots(original)});
    console.log(proof.file_path);process.exit(0);
  }
  const original=await start('create','create_model',{task},true);
  assert(original.private?.creation?.parameter_edit_support?.baseline_captured,JSON.stringify(original.last_error??original.next_action));
  const paths=sourceRoots(original);
  let before=await get('2026-before');
  if(!before){before=await rows(paths);shared(before);await put('2026-before',before);}
  const parameter=await apply('modify',await start('modify','modify_design_parameters',{parameter_edit:{
    creation_task_id:original.task_id,scope:'all',targets:paths.map(entity_path=>({entity_path})),changes:change}}));
  assert.equal(parameter.result.geometry_applied,true);
  const updated=await privateTask(original.task_id), source=updated.private.creation.parameter_source;
  assert.deepEqual(sourceRoots(updated),paths);
  for(const entry of source.entries) for(const [key,value] of Object.entries(change)) assert.equal(entry.source.task.parameters[key],value);
  const after=await rows(paths);shared(after);
  assert.notEqual(before.roots[0].digest,after.roots[0].digest,'2026 parameter edit must change the native geometry.');
  after.roots.forEach((r,i)=>assert.deepEqual(r.transform,before.roots[i].transform));
  await put('2026-after',after);
  const verified=await start('verify','verify_model',{creation_task_id:original.task_id,parameter_task_id:parameter.task_id},true);
  complete('verify',verified);assert.equal(verified.result.quality_accepted,true,JSON.stringify(verified.result.quality?.remaining));
  const delivery=await start('deliver','deliver_model',{source_task_id:verified.task_id},true);complete('deliver',delivery);
  assert.equal(delivery.result.parameter_source_discovery?.available,true,JSON.stringify(delivery.result.parameter_source_discovery));
  const proof=await readVerifiedModelAccessibilitySavedReceipt({taskStore:bridge.taskStore,deliveryTaskId:delivery.task_id});
  assert.equal(proof.parameter_binding?.creation_task_id,original.task_id);assert.equal(proof.parameter_binding.source_record_hash,source.source_record_hash);
  await put('handoff',{version:1,kind:family,file_path:proof.file_path,file:proof.file,source_record_hash:source.source_record_hash,
    creation_task_id:original.task_id,parameter_task_id:parameter.task_id,delivery_task_id:delivery.task_id,source_revision:proof.post_save_revision,paths});
  console.log('2027 must open the signed file at its original absolute path:',proof.file_path);process.exit(0);
}
assert.equal(caps.native_procedures?.timber_root_upgrade,'timber-root-upgrade.v1');
assert(caps.native_procedures.registered_families.some(f=>f.id===procedureType&&f.version===1));
const proof=await readVerifiedModelAccessibilitySavedReceipt({taskStore:bridge.taskStore,deliveryTaskId:handoff.delivery_task_id});
assert.equal(proof.file_path,fixture);assert.deepEqual(proof.file,handoff.file);assert.equal(proof.parameter_binding?.source_record_hash,handoff.source_record_hash);
await registerTimberRuntime(state);
const paths=handoff.paths;
const marker={pid:startup.pid,fixture};
const previous=await get('2027-session');
if(previous)assert.deepEqual(previous,marker,'Complete this in-memory test in the same 2027 process; use a fresh handoff for a new test.');
else await put('2027-session',marker);
async function observe(select){
  const request=randomUUID(), expected={request,fixture,pid:startup.pid,paths,select};
  const observed=path.join(host,'legacy-upgrade-observer.json');
  const observer=await read(observed).catch(()=>null);
  assert.equal(observer?.pid,startup.pid,'Load qa-legacy-upgrade-observer.rb in the dedicated 2027 startup; see the driver instructions.');
  const out=path.join(host,'legacy-upgrade-'+request+'.json');
  const temp=path.join(host,'legacy-upgrade-request.'+request+'.tmp');
  await fs.writeFile(temp,JSON.stringify(expected),{flag:'wx',mode:0o600});
  await fs.rename(temp,path.join(host,'legacy-upgrade-request.json'));
  const end=Date.now()+timeoutMs;
  while(Date.now()<end){
    const response=await read(out).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(response){
      assert.equal(response.request,request);assert.equal(response.pid,startup.pid);assert.equal(response.fixture,fixture);
      assert(!response.error,response.error);return response;
    }
    await delay(400);
  }
  throw Error('Timed out waiting for native selection and material observation: '+request);
}
let baseline=await get('2027-before');
if(!baseline){
  const current=await rows(paths);shared(current);
  const original=await get('2026-after');
  for(let i=0;i<2;i++){
    for(const key of ['definition','definition_name','transform','material','tag','visible'])assert.deepEqual(current.roots[i][key],original.roots[i][key],key);
  }
  const model=await observe(true);
  assert.equal(model.selected_pid,String(paths[0].slice(4)));
  assert(model.instances[0].materials.some(m=>m.material!==null && m.front_faces>0),'Expected actual painted geometry in the source');
  baseline={current,model};await put('2027-before',baseline);
}
let preview=await get('2027-preview');
if(!preview){
  // Use the native Selection API, including when retrying a failed preview.
  await observe(true);
  const readOnly=await bridge.start_agent_task({intent:'preflight_model',instruction:'Inspect the current selected copy from the signed legacy delivery.',
    inputs:{runtime:'queue',timeout_ms:timeoutMs,timber_upgrade:{selection:'current'}}});
  assert(readOnly.task_id,JSON.stringify(readOnly.error));
  const response=await privateTask(readOnly.task_id);
  complete('preview',response);const report=response.result;
  await put('2027-preview-report',report);
  assert.equal(report.selection_count,1,JSON.stringify(report));
  const selected=report.selections.find(s=>s.selected_path===paths[0]||s.selected_entity_path===paths[0]||s.candidates?.some(c=>c.entity_path===paths[0]));
  const candidate=selected?.candidates?.find(c=>c.part_id===chosenMember && (selectedMember?c.entity_path?.startsWith(paths[0]+'.'):c.entity_path===paths[0]));
  assert(candidate?.convertible,JSON.stringify({original_revision:proof.post_save_revision,current_revision:baseline.current.revision,
    saved_guid:proof.after_identity?.model_guid,saved_geometry_digest:proof.saved_geometry_digest??null,
    saved_version:proof.saved_by_sketchup??proof.saved_file_format,current:baseline.current.provenance,report},null,2));
  assert.equal(candidate.reviewed_inputs.timber_upgrade.saved_delivery_task_id,handoff.delivery_task_id);
  assert.equal(candidate.reviewed_inputs.timber_upgrade.creation_task_id,handoff.creation_task_id);
  assert.equal(candidate.conversion.native_family,procedureType);
  assert.equal(candidate.occurrence.shared_definition,true);assert.equal(candidate.occurrence.definition_occurrences,2);
  preview=candidate;await put('2027-preview',preview);
}
const changed=await apply('upgrade',await start('upgrade','reviewed_existing_model_edit',{...preview.reviewed_inputs,save_model:false}));
assert.equal(changed.state,'completed');
const current=await rows(paths),native=await observe(false);
let memberReadback;
if(selectedMember) {
  assert.equal(current.roots[0].procedure,null);
  const report=await bridge.adopt_open_model({...opts,read_only:true,recursive:true,recursive_roots:paths,
    recursive_limit:5000,assembly_projection:true});
  const logical=task.id+'-'+chosenMember;
  const members=paths.map(root=>report.recursive_index.filter(row=>row.parent_entity_path===root && row.name===logical));
  assert(members.every(rows=>rows.length===1),'Expected one saved semantic placement per root.');
  const [converted,peer]=members.map(rows=>rows[0]);
  assert.equal(converted.native_procedure?.procedure_type,procedureType);
  assert.equal(peer.native_procedure,null);
  assert.notEqual(converted.entity_definition_persistent_id,peer.entity_definition_persistent_id);
  assert.deepEqual(converted.world_transform,preview.occurrence.world_transform);
  assert.equal(converted.material??null,preview.occurrence.assigned_material??null);
  memberReadback={chosenMember,converted_path:converted.entity_path,peer_path:peer.entity_path,
    family:procedureType,native_parameters:converted.native_procedure.parameters};
} else {
  assert.equal(current.roots[0].procedure,procedureType);
  assert.equal(current.roots[0].parameters[Object.keys(change)[0]],Object.values(change)[0]);
  if (family !== 'generic') {
    for (const [key, expected] of Object.entries({...task.parameters, ...change})) {
      assert.equal(current.roots[0].parameters[key], expected, 'Converted hall parameter '+key);
    }
  }
}
assert.notEqual(current.roots[0].definition,current.roots[1].definition);
assert.deepEqual(current.roots[1],baseline.current.roots[1],'The second shared copy changed.');
for(const key of ['path','transform','material','tag','visible','bounds']) assert.deepEqual(current.roots[0][key],baseline.current.roots[0][key],key);
for(const [index,item] of native.instances.entries()){
  const before=baseline.model.instances[index];
  for(const key of ['pid','transform','material','layer','hidden'])assert.deepEqual(item[key],before[key],key);
  assert.deepEqual(item.materials.map(m=>[m.material,m.color,m.front_faces,m.back_faces]),
    before.materials.map(m=>[m.material,m.color,m.front_faces,m.back_faces]),'Painted native faces changed');
  for(const [k,m] of item.materials.entries())for(const side of ['front_area','back_area'])
    assert(Math.abs(m[side]-before.materials[k][side])<=Math.max(1e-4,Math.abs(m[side])*1e-6),'Painted surface area changed');
}
// The first upgrade is a real unsaved in-memory change. Even the untouched
// peer must now fail the signed unchanged-2026-document check.
const selectedPeer=await observe('peer');assert.equal(selectedPeer.selected_pid,paths[1].slice(4));
const denied=await bridge.start_agent_task({intent:'preflight_model',instruction:'Read the remaining peer in the now modified legacy document.',
  inputs:{runtime:'queue',timeout_ms:timeoutMs,timber_upgrade:{selection:'current'}}});
const rejection=await privateTask(denied.task_id);complete('post-edit negative preview',rejection);
assert.equal(rejection.result.convertible_count,0,JSON.stringify(rejection.result));
assert(rejection.result.selections.some(s=>s.code==='MODEL_REVISION_MISMATCH' ||
  s.candidates?.some(c=>c.code==='MODEL_REVISION_MISMATCH')),JSON.stringify(rejection.result));
await put('2027-negative-preview',rejection.result);
const immutable=await readVerifiedModelAccessibilitySavedReceipt({taskStore:bridge.taskStore,deliveryTaskId:handoff.delivery_task_id});
assert.deepEqual(immutable.file,proof.file,'The original 2026 delivery was overwritten.');
await put('2027-result',{reviewed_task_id:changed.task_id,current,native,member:memberReadback,source_file:immutable.file,passed:true});
console.log('Verified the 2026 creation and edit, the signed delivery, 2027 native selection, and isolated conversion of one placed instance.');
