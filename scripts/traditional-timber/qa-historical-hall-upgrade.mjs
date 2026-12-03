import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {SketchUpBridge} from '../../src/bridge.mjs';
import {QueueRuntime} from '../../src/queue-runtime.mjs';
import {assertHistoricalSession, captureHistoricalCommit, finalizeHistoricalCommit} from './historical-upgrade-receipt.mjs';
import {readVerifiedModelAccessibilitySavedReceipt} from '../../src/model-accessibility-delivery.mjs';

// A genuine historical delivery can have one root, unlike the two-copy
// acceptance fixture. Use its original signed path and source store.
const host=await fs.realpath(process.argv[2]);
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const write=async (key,value)=>fs.writeFile(path.join(host,key+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
const prior=async key=>read(path.join(host,key+'.json')).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
const s=await prior('source'),ready=await prior('ready');
assert(['historical-hall','historical-column','historical-frame'].includes(s.case));assert.equal(ready.path,s.fixture);
assert.equal(ready.state,path.join(host,'state'));assert.equal(ready.version.split('.')[0],'27');
const pid=ready.pid;
const mode = process.argv[3];
assert([undefined,'--capture-late-commit','--resume-committed'].includes(mode), 'Unknown historical upgrade mode');
const previousApply = await prior('apply');
const recovering = mode === '--resume-committed' || mode === '--capture-late-commit'
  || previousApply?.error?.details?.queue_request?.method === 'build_model' || Boolean(await prior('late-native-receipt'));
if (mode !== '--capture-late-commit') {
  try { process.kill(pid,0); }
  catch (error) {
    if (error.code !== 'ESRCH') throw error;
    throw new Error('原 SketchUp 测试进程已经退出，无法在该文档完成几何验收。');
  }
}
const timeoutMs=600000, state=ready.state,auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;
if (!recovering) assert(auth);
const queueOptions={queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations'),timeoutMs};
const newBridge = queueRuntime => new SketchUpBridge({queueRuntime,agentContract:{rootDir:s.store},approval:{stateDir:path.join(host,'approvals')},
  sessionContract:{stateDir:path.join(host,'sessions')},executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true,
    ...(auth ? {development_model_auto_approval:{enabled:true,authorization_ref:auth,allowed_roots:[path.dirname(s.fixture)],allowed_risks:['S1','S2','S3'],max_affected_instances:16,allow_save_model:false}} : {})}});
async function captureOriginal(failed) {
  const offline = new QueueRuntime(queueOptions);
  offline.call = () => { throw new Error('Late commit capture must not call SketchUp'); };
  return captureHistoricalCommit({host, state, failed, request:await prior('apply-request'), review:await prior('review'),
    bridge:newBridge(offline), prior, write, liveHostPid:mode === '--capture-late-commit' ? undefined : pid});
}
if (mode === '--capture-late-commit') {
  await captureOriginal(previousApply);
  console.log('Original late timber commit confirmed without a SketchUp call.');
  process.exit(0);
}
const queueRuntime = new QueueRuntime(queueOptions), bridge = newBridge(queueRuntime);
function limitToCommittedReadback() {
  const call = queueRuntime.call.bind(queueRuntime);
  queueRuntime.call = (method,params) => {
    assert(method === 'get_session_state' || (method === 'adopt_open_model' && params?.read_only === true),
      'Committed historical upgrade only permits original-session readback');
    return call(method,params);
  };
}
// Record the original host or transport error privately before the public
// envelope reduces an unexpected post-write failure to a generic message.
const failTask=bridge.agentGateway.failTask.bind(bridge.agentGateway);
bridge.agentGateway.failTask=async (task,error)=>{
  await fs.appendFile(path.join(host,'gateway-failures.jsonl'),JSON.stringify({
    task_id:task.task_id,state:task.state,code:error.code,message:error.message,
    stack:error.stack?.split('\n').slice(0,7),details:error.details
  })+'\n',{mode:0o600});
  return failTask(task,error);
};
const proof=()=>readVerifiedModelAccessibilitySavedReceipt({taskStore:bridge.taskStore,deliveryTaskId:s.delivery});
const original=await proof();assert.equal(original.file_path,s.fixture);assert.equal(original.file.sha256,s.source_sha256);
assert.equal(original.saved_file_format.split('.')[0],'26');
const originalTask=await bridge.taskStore.getTask(original.parameter_binding.creation_task_id,{includePrivate:true});
const record=originalTask.private.creation.parameter_source;
assert.equal(record.source_record_hash,original.parameter_binding.source_record_hash);
const entry=record.entries.find(e=>e.target.entity_path===s.root);assert(entry);
const task=entry.source.task;
const cases={
  'historical-hall':{selected:'@root',family:'hall'},
  'historical-frame':{selected:'frame',family:'assembly.frame'},
  'historical-column':{selected:'@path/'+[task.id+'-frame',task.id+'-main-column-0--1'].join('/'),family:'member.column'}
};
const selected=cases[s.case].selected,type='alma.timber.yf_dian.'+cases[s.case].family;
const opts={runtime:'queue',timeoutMs};
async function dispatch(key,intent,inputs) {
  const saved=await prior(key),request=await prior(key+'-request') || {intent,idempotency_key:'historical-r2-'+s.case+'-'+pid+'-'+key,instruction:'Verify the selected source-bound historical timber conversion.',inputs:{runtime:'queue',timeout_ms:timeoutMs,...inputs}};
  if (!await prior(key+'-request'))await write(key+'-request',request);
  const outcome=saved||await bridge.start_agent_task(request);
  if (!saved)await write(key,outcome);
  assert(outcome.task_id,JSON.stringify(outcome));
  return bridge.taskStore.getTask(outcome.task_id,{includePrivate:true});
}
async function connect(key) {
  const c=await dispatch(key,'discover',{topic:'connect'});assert.equal(c.state,'completed',JSON.stringify(c.last_error));return c.task_id;
}
async function meter(phase) {
  const canonical=await prior(phase+'-physical');
  if(canonical)return canonical;
  const token=randomUUID(),filename=path.join(host,'physical-'+token+'.json'),temporary=path.join(host,'physical-'+token+'.tmp');
  await fs.writeFile(temporary,JSON.stringify({pid,fixture:s.fixture,root:s.root,request:token}),{flag:'wx'});
  await fs.rename(temporary,path.join(host,'physical-request.json'));
  const deadline=Date.now()+timeoutMs;let result;
  while(Date.now()<deadline) {
    result=await read(filename).catch(error=>{if(error.code==='ENOENT') return null;throw error;});
    if(result)break;await delay(300);
  }
  assert(result);assert.equal(result.request,token);assert(!result.error,result.error);await write(phase+'-physical',result);return result;
}
let baseline, reviewed, committed;
if (recovering) {
  baseline = await prior('before-physical');
  assert(baseline, 'The original pre-upgrade physical sample is required');
  limitToCommittedReadback();
  committed = await captureOriginal(previousApply);
} else {
  assert.equal((await bridge.get_model_info(opts)).source_path,s.fixture);
  baseline=await meter('before');
  let preview=await prior('candidate');
  if(!preview) {
    const request=selected==='@root'?{selection:'current'}:{creation_task_id:record.creation_task_id,saved_delivery_task_id:s.delivery,root_path:s.root,part_id:selected};
    const result=await dispatch('source-preview','preflight_model',{timber_upgrade:request});
    assert.equal(result.state,'completed',JSON.stringify(result.last_error));
    const report=result.result;
    await write('preview-summary',{kind:report.kind,selections:report.selections?.map(row=>({entity_path:row.entity_path,code:row.code,reason:row.reason,details:row.details,
      candidates:row.candidates.map(c=>({part_id:c.part_id,convertible:c.convertible,code:c.code,reason:c.reason}))})),member:report.upgrade?.member||report.member});
    if(selected==='@root') {
      const candidate=report.selections.find(row=>row.entity_path===s.root)?.candidates.find(c=>c.part_id==='@root');
      assert(candidate?.convertible,JSON.stringify(report.selections.map(r=>[r.code,r.reason,r.details,r.candidates.map(c=>[c.part_id,c.code,c.reason])])));preview=candidate.reviewed_inputs;
    } else {
      // The explicit public preview returns the frozen binding directly.
      const binding=report.upgrade||report.binding||report;
      const member=binding.member;
      assert.equal(member?.part_id,selected,JSON.stringify(Object.keys(report)));
      preview=report.reviewed_inputs||{runtime:'queue',timber_upgrade:{...request,
        ...(binding.model_revision && report.document_binding ? {expected:{model_revision:binding.model_revision,document_binding:report.document_binding,
          entity_path:member.entity_path,source_record_hash:record.source_record_hash}}:{})}};
    }
    assert.equal(preview.timber_upgrade.saved_delivery_task_id,s.delivery);await write('candidate',preview);
  }
  const connection=await connect('review-connect');
  reviewed=await dispatch('review','reviewed_existing_model_edit',{...preview,timeout_ms:timeoutMs,connection_task_id:connection,save_model:false});
  if(reviewed.state==='approved'){
    const key='apply';
    let answer=await prior(key);
    if(!answer){
      const req=await prior(key+'-request')||{task_id:reviewed.task_id,idempotency_key:'historic-'+s.case+'-'+pid+'-apply',input:{connection_task_id:await connect('apply-connect')}};
      if(!await prior(key+'-request'))await write(key+'-request',req);
      answer=await bridge.submit_agent_task_input(req);await write(key,answer);
    }
    reviewed=await bridge.taskStore.getTask(reviewed.task_id,{includePrivate:true});
  }
  if (reviewed.state === 'failed' && reviewed.last_error?.details?.queue_request?.method === 'build_model') {
    limitToCommittedReadback();
    committed = await captureOriginal(await prior('apply'));
  }
}
if (committed) {
  const binding = committed.task.private.timber_upgrade;
  assert.equal(binding.root_path,s.root);
  assert.equal(binding.creation_task_id,record.creation_task_id);
  assert.equal(binding.source_record_hash,record.source_record_hash);
  assert.equal(binding.member.part_id,selected);
  assert.equal(committed.task.inputs.timber_upgrade.saved_delivery_task_id,s.delivery);
  reviewed = await finalizeHistoricalCommit({...committed,bridge});
}
assert.equal(reviewed.state,'completed',JSON.stringify({error:reviewed.last_error,next:reviewed.next_action,state:reviewed.state}));
const after=await meter('after');
for (const sample of [baseline,after]) {
  assert.equal(sample.pid,pid,'Physical sample belongs to another SketchUp process');
  assert.equal('pid:'+sample.root.pid,s.root,'Different measured root');
}
for(const field of ['pid','transform','material','layer','hidden'])assert.deepEqual(after.root[field],baseline.root[field],field);
assert.deepEqual(after.root.materials.map(({material,color,front_faces,back_faces})=>({material,color,front_faces,back_faces})),
  baseline.root.materials.map(({material,color,front_faces,back_faces})=>({material,color,front_faces,back_faces})));
for(let i=0;i<after.root.materials.length;i++)for(const key of ['front_area','back_area'])
  assert(Math.abs(after.root.materials[i][key]-baseline.root.materials[i][key])<=Math.max(0.001,Math.abs(after.root.materials[i][key])*1e-6));
assert.equal(after.selected_family,type);
if(selected==='@root'){
 for(const [key,v] of Object.entries(task.parameters))assert.equal(after.selected_parameters[key],v,key);
 const expected=['frame','enclosure','roof','subsidiary','ridges','chiwei','terminals'].map(name=>'alma.timber.yf_dian.assembly.'+name);
 assert.deepEqual(after.sections.map(section=>section.family).sort(),expected.sort());
}else{
 assert.equal(after.root_family,null);assert.equal(after.sibling_family,null);
 if(s.case==='historical-column')assert.equal(after.selected_parameters.column_diameter_mm,717.75);
 if(s.case==='historical-frame'){
   assert.equal(after.selected_parameters.middle_bay_chi,task.parameters.middle_bay_chi);
   assert.equal(after.sections.filter(section=>section.family).length,1);
   assert.equal(after.frame_column_family,'alma.timber.yf_dian.member.column');
 }
 assert.equal(after.sibling_digest,baseline.sibling_digest);
}
assert.deepEqual((await proof()).file,original.file);
if (committed) assertHistoricalSession(await queueRuntime.getSessionState(), reviewed, committed.receipt);
const verified={pid,host:ready.version,source_format:original.saved_file_format,delivery:s.delivery,source_sha256:s.source_sha256,source_record_hash:record.source_record_hash,
  reviewed_task:reviewed.task_id,case:s.case,selected,family:type,sections:after.sections,parameters:after.selected_parameters,material_groups:after.root.materials.length,placement:after.root.transform,
  ...(committed ? {receipt_id:committed.receipt.receipt_id,model_revision:committed.receipt.model_revision_after,document_id:reviewed.inputs.session_contract.document_id,
    session_id:reviewed.inputs.session_contract.session_id,late_commit_finalized:true}: {})};
const existing=await prior('verified');
if (existing) assert.deepEqual(existing,verified,'Historical verification conflicts with the recorded result');
else await write('verified',verified);
console.log('Verified',s.case,reviewed.task_id);
