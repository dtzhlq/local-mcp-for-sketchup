import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SketchUpBridge } from '../src/bridge.mjs';
import { MockRuntime } from '../src/mock-runtime.mjs';
import { getRuntimeCapabilities } from '../src/capabilities.mjs';
import { sha256Canonical } from '../src/agent-contract.mjs';
import { modelInfoFromSnapshot } from '../src/model-inspection.mjs';

// Offline transport/geometry fixtures, using the actual Gateway, private task
// store, Session Contract and reviewed mutation/receipt flow. No SketchUp host,
// live queue request or live approval is created by this test.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'parameter-design-gateway-'));
const code = JSON.stringify({version:1, units:'mm', operations:[
  {op:'component_definition',name:'Input',size:[100,100,100]},
  {op:'component_instance',id:'array',name:'Array',definition:'Input',origin:[0,0,0]}
]});
const design = {procedure_type:'copy_along',target_id:'array',parameters:{distribution:'count',count:3},
  editable_parameters:['count'],invariants:['Preserve the source and path controls.'],
  affected_scope:{target_id:'array',instance_policy:'single'},input_groups:[]};
let sequence=0;
const next = label => `parameter-${label}-${++sequence}`;
const refused = async action => { try { const result=await action(); assert.ok(result.error,'Expected an explicit rejection'); return result.error.code; } catch(error) { if(error.code==='ERR_ASSERTION') throw error; return error.code; } };
try {
  await verifyParameterRoutes();
  await verifyParameterEnvelopes();
  await verifyParameterCorrections();
  const fixture = await makeFixture('native');
  const {bridge,queue}=fixture;
  const fresh = async () => (await bridge.create_queue_handshake()).session_contract;
  const start = (inputs, key=next('create')) => bridge.start_agent_task({intent:'create_model',instruction:'Build a native adjustable array.',idempotency_key:key,inputs:{runtime:'queue',code:code.replaceAll('Array',`Array_${key}`).replace('"origin":[0,0,0]',`"origin":[${parseInt(sha256Canonical(key).slice(7,11),16)*300},0,0]`),...inputs}});
  const raw = task => bridge.taskStore.getTask(typeof task==='string'?task:task.task_id,{includePrivate:true});
  const approve = async taskId => {
    const review=await raw(taskId);
    assert.equal(review.state,'awaiting_review',JSON.stringify(review.last_error));
    await bridge.approvalAuthority.recordTrustedDecision(review.result.approval_challenge,
      {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  };
  const choice=await start({session_contract:await fresh()});
  assert.equal(choice.task_state,'awaiting_input');
  assert.equal((await raw(choice)).result.kind,'parameter_design_selection');
  assert.equal(queue.builds,0,'mode choice must precede geometry');
  assert.equal(choice.result.host.classification,'native_available');
  assert.deepEqual(choice.result.choices,['native_parametric','static_geometry']);
  assert.deepEqual(choice.result.control_contract.follow_me.numeric_parameters,[]);
  assert.deepEqual(choice.result.control_contract.follow_me.source_geometry_controls,['path','profiles']);
  assert.ok(choice.result.control_contract.solid_tools.source_geometry_controls.includes('operands'));
  const chosen=await bridge.submit_agent_task_input({task_id:choice.task_id,idempotency_key:next('static-choice'),
    input:{modeling_mode:'static_geometry',session_contract:await fresh()}});
  assert.equal(chosen.task_state,'completed',JSON.stringify(chosen.error));
  assert.equal((await raw(chosen)).result.modeling_selection.host.classification,'native_available');
  assert.equal(queue.builds,1);

  // A new native task creates one input root, then waits for ordinary review.
  const nativeStartKey=next('native');
  const nativeInputs={modeling_mode:'native_parametric',parameter_design:design,session_contract:await fresh()};
  const native=await start(nativeInputs,nativeStartKey);
  let parent=await raw(native);
  assert.equal(parent.state,'awaiting_input',JSON.stringify(parent.last_error));
  assert.equal(parent.result.stage,'inputs_created_native_pending',JSON.stringify({error:parent.last_error,result:parent.result}));
  assert.equal(parent.result.geometry_created,true);
  assert.equal(parent.result.native_generated,false);
  assert.equal(native.result.host.classification,'native_available');
  assert.equal(native.result.parameter_design.procedure_type,'copy_along');
  assert.ok(native.result.approval_challenge?.challenge_id);
  const created=parent.private.parameter_creation.creation_task_id;
  const reviewed=parent.private.parameter_creation.review_task_id;
  assert.ok(created&&reviewed);
  assert.equal((await raw(reviewed)).state,'awaiting_review',JSON.stringify((await raw(reviewed)).last_error));
  assert.equal(queue.creationBuilds,2);
  assert.equal(queue.nativeBuilds,0);
  const replay=await start(nativeInputs,nativeStartKey);
  assert.equal(replay.idempotent_replay,true);
  await bridge.resume_agent_task({task_id:native.task_id});
  assert.equal(queue.creationBuilds,2,'resume never repeats input creation');

  const frozen=await bridge.submit_agent_task_input({task_id:native.task_id,idempotency_key:next('frozen'),
    input:{parameter_correction_token:'cannot-rewrite-dispatched-plan',parameter_design:{...design,parameters:{distribution:'count',count:8}}}});
  assert.equal(frozen.error.code,'INVALID_ARGUMENT');
  assert.equal(queue.nativeBuilds,0);
  const unapproved=await bridge.submit_agent_task_input({task_id:native.task_id,idempotency_key:next('unapproved'),input:{session_contract:await fresh()}});
  assert.equal((await raw(reviewed)).last_error.code,'APPROVAL_REQUIRED',JSON.stringify(unapproved));
  assert.equal(queue.nativeBuilds,0);
  const injected=await refused(()=>bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Do not allow source injection.',idempotency_key:next('inject'),
    inputs:{runtime:'queue',parameter_creation_task_id:native.task_id,save_model:false,operations:[{op:'rename',target_id:'old',name:'Changed'}]}}));
  assert.ok(['INVALID_ARGUMENT','IDEMPOTENCY_CONFLICT'].includes(injected),injected);
  assert.equal(queue.nativeBuilds,0);

  await approve(reviewed);
  const executionKey=next('attach');
  const executionInput={session_contract:await fresh()};
  const completed=await bridge.submit_agent_task_input({task_id:native.task_id,idempotency_key:executionKey,input:executionInput});
  parent=await raw(native);
  assert.equal(parent.state,'completed',JSON.stringify(completed));
  assert.equal(parent.result.stage,'native_completed');
  assert.equal(parent.result.native_generated,true);
  assert.equal(parent.result.actual_controls.count,3);
  assert.equal(completed.result.actual_controls.count,3,'guided reply retains actual controls');
  assert.equal(completed.result.host.classification,'native_available');
  assert.equal(completed.result.native_generated,true);
  assert.equal(queue.nativeBuilds,1);
  assert.ok(await bridge.taskStore.loadTaskMutationReceipt(reviewed));
  await bridge.submit_agent_task_input({task_id:native.task_id,idempotency_key:executionKey,input:executionInput});
  await bridge.resume_agent_task({task_id:native.task_id});
  assert.equal(queue.builds,3,'replay and resume do not repeat either native or input writes');

  // The resulting occurrence remains editable through the existing public route.
  const rootPath=parent.result.affected_scope.root_path;
  const edit=await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Change the native array count.',idempotency_key:next('count'),
    inputs:{runtime:'queue',save_model:false,targets:[{entity_path:rootPath}],operations:[{op:'native_procedure_update',entity_path:rootPath,instance_policy:'single',parameters:{count:5}}]}});
  await approve(edit.task_id);
  const edited=await bridge.submit_agent_task_input({task_id:edit.task_id,idempotency_key:next('count-apply'),input:{session_contract:await fresh()}});
  assert.equal(edited.task_state,'completed',JSON.stringify(edited.error));
  assert.equal(queue.natives.get(rootPath).parameters.count,5);
  const updatedReadback=await queue.adoptOpenModel();
  assert.equal(updatedReadback.recursive_index.find(row=>row.entity_path===rootPath).native_procedure.output_summary.entity_count,5);
  assert.equal(queue.nativeBuilds,2);

  // Stale revision and another document cannot authorize a pending attachment.
  const stale=await start({modeling_mode:'native_parametric',parameter_design:design,session_contract:await fresh()});
  const staleParent=await raw(stale);
  await approve(staleParent.private.parameter_creation.review_task_id);
  const writes=queue.builds;
  queue.revision++;
  const staleResult=await bridge.submit_agent_task_input({task_id:stale.task_id,idempotency_key:next('stale'),input:{session_contract:await fresh()}});
  assert.equal(queue.builds,writes);
  assert.equal((await raw(stale)).result.native_generated,false,JSON.stringify(staleResult));
  assert.equal((await raw(staleParent.private.parameter_creation.review_task_id)).last_error.code,'MODEL_REVISION_MISMATCH');

  // A committed child can be recovered by the original parent without another write.
  const recovered=await makeFixture('recovered');
  const recoveryParent=await recovered.bridge.start_agent_task({intent:'create_model',instruction:'Resume a committed native child.',idempotency_key:next('recovery'),
    inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design}});
  let recoveryState=await recovered.bridge.taskStore.getTask(recoveryParent.task_id,{includePrivate:true});
  assert.equal(recoveryParent.error.code,'HANDSHAKE_REQUIRED');
  assert.equal(recoveryState.private.parameter_creation,undefined,'capability and geometry planning wait for the intended document connection');
  assert.equal(recovered.queue.builds,0);
  await recovered.bridge.submit_agent_task_input({task_id:recoveryParent.task_id,idempotency_key:next('recovery-create'),
    input:{session_contract:(await recovered.bridge.create_queue_handshake()).session_contract}});
  recoveryState=await recovered.bridge.taskStore.getTask(recoveryParent.task_id,{includePrivate:true});
  const recoveryReview=await recovered.bridge.taskStore.getTask(recoveryState.private.parameter_creation.review_task_id,{includePrivate:true});
  await recovered.bridge.approvalAuthority.recordTrustedDecision(recoveryReview.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  const childDone=await recovered.bridge.submit_agent_task_input({task_id:recoveryReview.task_id,idempotency_key:next('recovery-commit'),
    input:{session_contract:(await recovered.bridge.create_queue_handshake()).session_contract}});
  assert.equal(childDone.task_state,'completed',JSON.stringify(childDone.error));
  assert.equal((await recovered.bridge.taskStore.getTask(recoveryParent.task_id)).state,'awaiting_input');
  const writesBeforeResume=recovered.queue.builds;
  const adopt = recovered.queue.adoptOpenModel;
  for (const failure of ['truncated', 'interrupted']) {
    recovered.queue.adoptOpenModel = async () => {
      if (failure === 'interrupted') throw new Error('Offline readback interruption');
      return {...await adopt(), recursive_truncated:true, recursive_total_seen:5001};
    };
    const pending = await recovered.bridge.resume_agent_task({task_id:recoveryParent.task_id});
    assert.equal(pending.task_state,'awaiting_input');
    assert.equal(pending.result.native_status,'committed_unverified');
    assert.equal(pending.result.native_generated,null);
    assert.equal(pending.result.outcome_unknown,true);
    assert.equal(pending.result.evidence_level,'attachment_receipt');
    assert.equal(pending.next_action.tool,'resume_agent_task');
    assert.match(pending.next_action.reason,/read-only/);
    if (failure === 'truncated') assert.match(pending.error.message,/5000/);
    assert.equal(recovered.queue.builds,writesBeforeResume);
  }
  recovered.queue.adoptOpenModel = adopt;
  const resumed=await recovered.bridge.resume_agent_task({task_id:recoveryParent.task_id});
  assert.equal(resumed.result.native_status,'verified');
  assert.equal(resumed.task_state,'completed',JSON.stringify(resumed.error));
  assert.equal(recovered.queue.builds,writesBeforeResume,'parent resumes the committed child, never reattaches');
  const fabricated=await recovered.bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Reject a fabricated native source.',idempotency_key:next('fake-source'),
    inputs:{runtime:'queue',parameter_creation_task_id:recoveryState.private.parameter_creation.creation_task_id,save_model:false}});
  assert.equal(fabricated.error.code,'PLAN_HASH_MISMATCH');
  assert.equal(recovered.queue.builds,writesBeforeResume);

  // Another task cannot acquire a second attachment from this parent's source.
  const secondReview=await refused(()=>recovered.bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Reject another attachment task for the same parent.',idempotency_key:next('second-review'),
    inputs:{runtime:'queue',parameter_creation_task_id:recoveryParent.task_id,save_model:false}}));
  assert.ok(['PLAN_HASH_MISMATCH','IDEMPOTENCY_CONFLICT'].includes(secondReview),secondReview);
  assert.equal(recovered.queue.builds,writesBeforeResume);

  for(const variant of ['session','guard']) {
    const changed=await makeFixture('changed-'+variant);
    const task=await changed.bridge.start_agent_task({intent:'create_model',instruction:'Preserve the original session and protection capability.',idempotency_key:next(variant),
      inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,session_contract:(await changed.bridge.create_queue_handshake()).session_contract}});
    const state=await changed.bridge.taskStore.getTask(task.task_id,{includePrivate:true});
    const review=await changed.bridge.taskStore.getTask(state.private.parameter_creation.review_task_id,{includePrivate:true});
    await changed.bridge.approvalAuthority.recordTrustedDecision(review.result.approval_challenge,
      {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
    if(variant==='session') changed.queue.sessionId='another-session-same-document-path';
    else changed.queue.outputGuard=false;
    const priorWrites=changed.queue.builds;
    await changed.bridge.submit_agent_task_input({task_id:task.task_id,idempotency_key:next(variant+'-submit'),
      input:{session_contract:(await changed.bridge.create_queue_handshake()).session_contract}});
    const after=await changed.bridge.taskStore.getTask(task.task_id,{includePrivate:true});
    assert.equal(after.result.native_generated,false);
    assert.equal(after.result.blocker.code,variant==='session'?'MODEL_IDENTITY_MISMATCH':'OPERATION_NOT_ALLOWED');
    assert.equal(changed.queue.builds,priorWrites);
  }

  // Supported input groups are unwrapped and attached in one reviewed batch.
  const unwrapping=await makeFixture('unwrap');
  const controlCode=JSON.stringify({version:1,units:'mm',operations:[
    {op:'component_definition',name:'Input',operations:[{op:'box',id:'source-box',name:'Source block',size:[100,100,100],origin:[0,0,0]},
      {op:'curve',id:'guide',name:'Guide path',points:[[0,200,0],[600,200,0]]}]},
    {op:'component_instance',id:'array',name:'Array',definition:'Input',origin:[0,0,0]}]});
  const unwrapParent=await unwrapping.bridge.start_agent_task({intent:'create_model',instruction:'Unwrap one supported new control and attach in the same review.',idempotency_key:next('unwrap'),
    inputs:{runtime:'queue',code:controlCode,modeling_mode:'native_parametric',parameter_design:{...design,input_groups:['guide']},session_contract:(await unwrapping.bridge.create_queue_handshake()).session_contract}});
  const unwrapState=await unwrapping.bridge.taskStore.getTask(unwrapParent.task_id,{includePrivate:true});
  assert.equal(unwrapState.result.stage,'inputs_created_native_pending',JSON.stringify(unwrapState.result));
  const unwrapReview=await unwrapping.bridge.taskStore.getTask(unwrapState.private.parameter_creation.review_task_id,{includePrivate:true});
  assert.equal(unwrapReview.state,'awaiting_review',JSON.stringify(unwrapReview.last_error));
  assert.deepEqual(unwrapReview.private.existing_edit_plan.dsl_document.operations.map(op=>op.op),['explode_entity','native_procedure_attach']);
  await unwrapping.bridge.approvalAuthority.recordTrustedDecision(unwrapReview.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  const unwrapped=await unwrapping.bridge.submit_agent_task_input({task_id:unwrapParent.task_id,idempotency_key:next('unwrap-apply'),
    input:{session_contract:(await unwrapping.bridge.create_queue_handshake()).session_contract}});
  assert.equal(unwrapped.task_state,'completed',JSON.stringify(unwrapped.error));
  assert.equal(unwrapping.queue.nativeBuilds,1);
  assert.equal(unwrapping.queue.explodedControls.size,1);

  // A real QA failure must point at read-only child reverification, never
  // a connection-only loop on the frozen parent or an automatic refinement.
  const qa = await makeFixture('quality-pending');
  const pending = await qa.bridge.start_agent_task({intent:'create_model',instruction:'Verify required detail before attachment.',idempotency_key:next('qa'),
    inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,
      detail_spec:{version:1,required_parts:[{id:'array',min_faces:100}]},
      session_contract:(await qa.bridge.create_queue_handshake()).session_contract}});
  assert.equal(pending.result?.stage,'inputs_created_quality_pending',JSON.stringify(pending.error));
  assert.equal(pending.result.native_status,'not_written');
  assert.equal(pending.next_action.tool,'submit_agent_task_input');
  assert.equal(pending.next_action.task_id,pending.result.creation_task_id);
  assert.ok(pending.next_action.required.includes('input.reverify=true'));
  const rechecked = await qa.bridge.submit_agent_task_input({task_id:pending.next_action.task_id,
    idempotency_key:next('recheck'),input:{reverify:true}});
  assert.equal(rechecked.task_state,'awaiting_input',JSON.stringify(rechecked.error));
  assert.equal(rechecked.result.quality_accepted,false);
  const stillPending = await qa.bridge.resume_agent_task({task_id:pending.task_id});
  assert.equal(stillPending.result.stage,'inputs_created_quality_pending');
  assert.equal(stillPending.result.review_task_id,null);
  assert.equal(qa.queue.builds,1);
  assert.equal(qa.queue.nativeBuilds,0);

  // A lost transport reply is never interpreted as no write or retried blindly.
  for(const phase of ['inputs','native']) {
    const lost=await makeFixture('lost-'+phase);
    if(phase==='inputs') lost.queue.loseCreationReply=true;
    const task=await lost.bridge.start_agent_task({intent:'create_model',instruction:'Preserve an uncertain mutation outcome.',idempotency_key:next('lost-'+phase),
      inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,session_contract:(await lost.bridge.create_queue_handshake()).session_contract}});
    let state=await lost.bridge.taskStore.getTask(task.task_id,{includePrivate:true});
    if(phase==='native') {
      const review=await lost.bridge.taskStore.getTask(state.private.parameter_creation.review_task_id,{includePrivate:true});
      await lost.bridge.approvalAuthority.recordTrustedDecision(review.result.approval_challenge,
        {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
      lost.queue.loseNativeReply=true;
      await lost.bridge.submit_agent_task_input({task_id:task.task_id,idempotency_key:next('lost-native-submit'),
        input:{session_contract:(await lost.bridge.create_queue_handshake()).session_contract}});
      state=await lost.bridge.taskStore.getTask(task.task_id,{includePrivate:true});
    }
    assert.equal(state.result.stage,phase==='inputs'?'inputs_outcome_unknown':'native_outcome_unknown');
    assert.equal(state.result.outcome_unknown,true);
    assert.equal(state.result.geometry_created,phase==='inputs'?null:true);
    assert.equal(state.result.native_generated,phase==='native'?null:false);
    const committedWrites=lost.queue.builds;
    const sourceBeforeCorrection=sha256Canonical(state.inputs);
    const rejectedCorrection=await lost.bridge.submit_agent_task_input({task_id:task.task_id,idempotency_key:next('unknown-correction'),
      input:{parameter_correction_token:'cannot-rewrite-an-unknown-operation',parameter_design:{...design,parameters:{distribution:'count',count:9}},code}});
    assert.equal(rejectedCorrection.error.code,'INVALID_ARGUMENT');
    assert.equal(sha256Canonical((await lost.bridge.taskStore.getTask(task.task_id,{includePrivate:true})).inputs),sourceBeforeCorrection);
    await lost.bridge.resume_agent_task({task_id:task.task_id});
    assert.equal(lost.queue.builds,committedWrites,'resume cannot repeat an uncertain mutation');
  }

  // A complete-looking input inventory cannot expand attachment to other roots.
  const outside=await makeFixture('outside');
  outside.queue.sharedOutside=true;
  const outsideParent=await outside.bridge.start_agent_task({intent:'create_model',instruction:'Reject shared input definitions outside the new root.',idempotency_key:next('outside'),
    inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,session_contract:(await outside.bridge.create_queue_handshake()).session_contract}});
  const outsideState=await outside.bridge.taskStore.getTask(outsideParent.task_id,{includePrivate:true});
  assert.equal(outsideState.result.geometry_created,true);
  assert.equal(outsideState.result.native_generated,false);
  assert.equal(outsideState.result.blocker.code,'OPERATION_NOT_ALLOWED');
  assert.equal(outside.queue.creationBuilds,1);
  assert.equal(outside.queue.nativeBuilds,0);
  const partialCorrection=await outside.bridge.submit_agent_task_input({task_id:outsideParent.task_id,idempotency_key:next('partial-correction'),
    input:{parameter_correction_token:'cannot-rewrite-partial-success',parameter_design:{...design,parameters:{distribution:'count',count:7}},code}});
  assert.equal(partialCorrection.error.code,'INVALID_ARGUMENT');
  assert.equal(outside.queue.creationBuilds,1);
  assert.equal(outside.queue.nativeBuilds,0);
  const blockedReviewId=outsideState.private.parameter_creation.review_task_id;
  const blockedCreationId=outsideState.private.parameter_creation.creation_task_id;
  assert.equal((await outside.bridge.taskStore.getTask(blockedReviewId)).state,'awaiting_input');
  outside.queue.sharedOutside=false;
  await outside.bridge.submit_agent_task_input({task_id:outsideParent.task_id,idempotency_key:next('prepare-again'),
    input:{session_contract:(await outside.bridge.create_queue_handshake()).session_contract}});
  const preparedAgain=await outside.bridge.taskStore.getTask(outsideParent.task_id,{includePrivate:true});
  const sameReview=await outside.bridge.taskStore.getTask(blockedReviewId,{includePrivate:true});
  assert.equal(preparedAgain.private.parameter_creation.creation_task_id,blockedCreationId);
  assert.equal(preparedAgain.private.parameter_creation.review_task_id,blockedReviewId);
  assert.equal(sameReview.state,'awaiting_review',JSON.stringify(sameReview.last_error));
  assert.equal(outside.queue.creationBuilds,1,'preparation retry keeps the original input geometry');
  assert.equal(outside.queue.nativeBuilds,0);
  await outside.bridge.approvalAuthority.recordTrustedDecision(sameReview.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  const resumedAfterPreparation=await outside.bridge.submit_agent_task_input({task_id:outsideParent.task_id,idempotency_key:next('prepared-apply'),
    input:{session_contract:(await outside.bridge.create_queue_handshake()).session_contract}});
  assert.equal(resumedAfterPreparation.task_state,'completed',JSON.stringify(resumedAfterPreparation.error));
  assert.equal(outside.queue.creationBuilds,1);
  assert.equal(outside.queue.nativeBuilds,1);

  for(const [name,hostVersion,available] of [['legacy','26.2.242',false],['unknown',null,false],['missing','27.0.267',false]]) {
    const f=await makeFixture(name,{hostVersion,available});
    const contract=(await f.bridge.create_queue_handshake()).session_contract;
    const plain=await f.bridge.start_agent_task({intent:'create_model',instruction:'Ordinary geometry compatibility.',idempotency_key:next(name),inputs:{runtime:'queue',code,session_contract:contract}});
    assert.equal(plain.task_state,'completed',JSON.stringify(plain.error));
    const actual=(await f.bridge.taskStore.getTask(plain.task_id,{includePrivate:true})).result.modeling_selection;
    assert.equal(actual.host.classification,name==='missing'?'native_unavailable':name);
    const before=f.queue.builds;
    const rejected=await f.bridge.start_agent_task({intent:'create_model',instruction:'Require editable native geometry.',idempotency_key:next(name+'-native'),
      inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,session_contract:(await f.bridge.create_queue_handshake()).session_contract}});
    assert.equal(rejected.error.code,'OPERATION_NOT_ALLOWED');
    assert.equal(f.queue.builds,before,'unavailable native request must not fall back');
  }
  const mockNative=await bridge.start_agent_task({intent:'create_model',instruction:'Mock must not claim native success.',idempotency_key:next('mock'),
    inputs:{runtime:'mock',code,modeling_mode:'native_parametric',parameter_design:design}});
  assert.equal(mockNative.error.code,'OPERATION_NOT_ALLOWED');
  const unsafe=await makeFixture('unsafe',{guard:false});
  const denied=await unsafe.bridge.start_agent_task({intent:'create_model',instruction:'Require output protection before generation.',idempotency_key:next('unsafe'),
    inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,session_contract:(await unsafe.bridge.create_queue_handshake()).session_contract}});
  assert.equal(denied.error.code,'OPERATION_NOT_ALLOWED');
  assert.equal(unsafe.queue.builds,0);
  const direct=await bridge.start_agent_task({intent:'create_model',instruction:'General creation remains additive only.',idempotency_key:next('direct'),inputs:{runtime:'mock',modeling_mode:'static_geometry',code:JSON.stringify({version:1,units:'mm',operations:[{op:'native_procedure_attach',target_id:'old',instance_policy:'single',procedure_type:'copy_along',parameters:{distribution:'count',count:3}}]})}});
  assert.equal(direct.error.code,'OPERATION_NOT_ALLOWED');
  console.log('Parameter routes: zero-write host/input selection, version refusal, 2048/4096 projections, HTTP/MCP task references, QA handoff, committed readback recovery and unsaved delivery cards passed.');
  console.log('Parameter design Gateway: token-bound preflight correction, accepted-checkpoint recovery, pre-generation choice, native create/review/count edit, immutable source/scope, approval and revision refusal, replay-safe recovery, legacy/unknown/Mock and unsafe native rejection passed (offline transport fixture; no native host proof).');
} finally { await fs.rm(root,{recursive:true,force:true}); }

async function verifyParameterRoutes() {
  const tiny = await makeFixture('minimum-budget');
  tiny.bridge.agentGateway.trustedResponsePolicy = {max_context_chars:{guided:2048}};
  for (const inputs of [{code},{code,modeling_mode:'native_parametric',parameter_design:{...design,parameters:{distribution:'gap',gap:-1}}}]) {
    const row = await tiny.bridge.start_agent_task({intent:'create_model',instruction:'Keep field guidance within the minimum envelope.',
      idempotency_key:next('tiny'),inputs:{...inputs,runtime:'queue',session_contract:(await tiny.bridge.create_queue_handshake()).session_contract}});
    assert.ok(JSON.stringify(row).length <= 2048);
    if (inputs.modeling_mode) {
      assert.equal(row.result.full_result_artifact,row.presentation.full_result_artifact);
      assert.match(row.result.field_errors[0].message,/non-negative/);
      assert.ok(row.result.correction.token);
    } else assert.equal(row.result.control_contract.copy_along.parameter_rules.gap.units,'mm');
  }
  assert.equal(tiny.queue.builds,0);
  const {bridge, queue} = await makeFixture('routing');
  const start = async (intent, inputs) => bridge.start_agent_task({intent, instruction:'Inspect creation choices before any geometry.',
    idempotency_key:next('route'), inputs:{runtime:'queue', ...inputs, ...(intent === 'create_model'
      ? {session_contract:(await bridge.create_queue_handshake()).session_contract} : {})}});
  const native = {code, modeling_mode:'native_parametric', parameter_design:design};
  const capabilities = queue.getCapabilities;
  const state = queue.getSessionState;
  const override = (settings, plugin = {}) => {
    queue.getCapabilities = async () => {
      const current = await capabilities();
      Object.assign(current.native_procedures, settings);
      Object.assign(current.plugin, plugin);
      return current;
    };
  };
  for (const [settings, expected] of [
    [{}, ['copy_along','follow_me','solid_tools']],
    [{output_edit_guard:null}, []],
    [{supported_types:['follow_me','vendor.other']}, ['follow_me']],
    [{instance_policies:['all']}, []],
    [{supported_types:[]}, []]
  ]) {
    override(settings);
    const connect = await start('discover',{topic:'connect'});
    const catalog = await start('discover',{topic:'native_procedures'});
    const pre = await start('preflight_model',{code});
    const choice = await start('create_model',{code});
    assert.equal(choice.task_state,'awaiting_input');
    assert.equal(pre.result.execution_started,false);
    for (const result of [connect.result.parameter_creation,catalog.result.parameter_creation,pre.result,choice.result]) {
      assert.deepEqual(result.supported_procedures,expected);
      assert.deepEqual(result.choices,expected.length ? ['native_parametric','static_geometry'] : ['static_geometry']);
      if (!expected.length) assert.ok(result.reason);
    }
    assert.deepEqual(Object.keys(choice.result.control_contract),expected);
    if (!expected.includes('copy_along')) {
      assert.ok(!choice.result.native_design_example);
      const denied = await start('create_model',native);
      assert.equal(denied.ok,false);
      if (expected.length) {
        assert.deepEqual(denied.result.field_errors[0].choices,expected);
        assert.deepEqual(Object.keys(denied.result.control_contract),expected);
      } else assert.equal(denied.error.code,'OPERATION_NOT_ALLOWED');
    }
    assert.equal(queue.builds,0);
  }
  override({}, {sketchup_version:'26.2.242'});
  const old = await start('preflight_model',{code});
  assert.equal(old.result.host.classification,'legacy');
  assert.deepEqual(old.result.choices,['static_geometry']);
  assert.equal((await start('create_model',native)).error.code,'OPERATION_NOT_ALLOWED');
  override({});
  for (const field of ['task','scene_plan','source_image_model','refinement_code']) {
    const special = {[field]:field === 'refinement_code' ? code : {}};
    const implicit = await start('create_model', special);
    assert.notEqual(implicit.result?.kind,'parameter_design_selection');
    for (const intent of ['create_model','preflight_model']) {
      const denied = await start(intent,{...native,...special});
      assert.equal(denied.error.code,'INVALID_ARGUMENT');
      assert.ok(denied.error.message.includes(field),denied.error.message);
    }
  }
  const multi = JSON.parse(code);
  multi.operations.push({...multi.operations.at(-1),id:'second'});
  const rewrite = await start('create_model',{code:JSON.stringify(multi)});
  assert.equal(rewrite.result.native_availability,'rewrite_required');
  assert.deepEqual(rewrite.result.choices,['static_geometry']);
  const invalid = await start('preflight_model',{...native,parameter_design:{...design,parameters:{distribution:'gap',gap:-1}}});
  assert.equal(invalid.result.dispatch_state,'not_dispatched');
  assert.equal(invalid.result.control_contract.copy_along.parameter_rules.gap.minimum,0);
  assert.ok(!invalid.result.correction,'read-only preflight cannot issue a creation correction token');
  const valid = await start('preflight_model',{...native,parameter_design:{...design,parameters:{distribution:'gap',gap:0}}});
  assert.equal(valid.result.design_validated,true);
  for (const [parameters, message] of [[{distribution:'gap',gap:-1},/non-negative/],
    [{distribution:'distance',distance:0},/positive/],[{distribution:'count',count:10001},/2 to 10000/]]) {
    const rejected = await start('create_model',{...native,parameter_design:{...design,parameters}});
    assert.match(rejected.result.field_errors[0].message,message);
    assert.ok(rejected.result.full_result_artifact);
    assert.equal(rejected.result.control_contract.copy_along.parameter_rules.gap.units,'mm');
  }
  for (const parameter_design of [undefined,{...design,procedure_type:'unavailable'}]) {
    const missing = await start('create_model',{...native,parameter_design});
    assert.ok(missing.result.correction.token);
    assert.equal(missing.result.control_contract.copy_along.parameter_rules.gap.minimum,0);
    assert.ok(JSON.stringify(missing).length <= 4096);
  }
  for (const failure of ['plugin','session','hash']) {
    override({}, {version:failure === 'plugin' ? '0.5.0' : '0.5.1'});
    queue.getSessionState = async () => ({...await state(),...(failure === 'hash' ? {model_revision_source_sha256:'0'.repeat(64)}
      : failure === 'session' ? {plugin_version:'0.5.0'} : {})});
    const blocked = await start('discover',{topic:'connect'});
    assert.equal(blocked.ok,false);
    assert.equal(blocked.error.code,failure === 'hash' ? 'HANDSHAKE_CAPABILITIES_MISMATCH' : 'HANDSHAKE_PLUGIN_VERSION_MISMATCH');
    assert.equal(blocked.result.gateway_creation_allowed,false);
    assert.equal(blocked.result.version_guidance.options.length,2);
    assert.ok(!blocked.result.connection_task_id);
    assert.ok(!(await bridge.taskStore.getTask(blocked.task_id,{includePrivate:true})).private?.connection);
  }
  assert.equal(queue.builds,0);
}

async function wireCalls(bridge) {
  const {Readable} = await import('node:stream');
  const {createHttpServer} = await import('../src/http-server.mjs');
  const {McpProtocol,MODERN_VERSION} = await import('../src/mcp-protocol.mjs');
  const http = createHttpServer({bridge,stateDir:root});
  const stdio = new McpProtocol(bridge);
  return async (name, args) => {
    const rpc = await stdio.handle({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args,
      _meta:{'io.modelcontextprotocol/protocolVersion':MODERN_VERSION,'io.modelcontextprotocol/clientCapabilities':{}}}});
    const serial = JSON.parse(rpc.result?.content?.[0]?.text || 'null');
    assert.ok(serial?.kind,JSON.stringify(rpc.error || serial));
    assert.deepEqual(serial,rpc.result.structuredContent);
    let body;
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(args))]), {method:'POST',url:'/tools/'+name,
      headers:{authorization:'Bearer '+http.almaConfig.sessionSecret,'content-type':'application/json'}});
    await http.almaRequestHandler(request,{writeHead(){},end(value){body=JSON.parse(value);}});
    return {serial,body};
  };
}

async function verifyParameterEnvelopes() {
  const {bridge,queue} = await makeFixture('transport');
  const call = await wireCalls(bridge);
  const start = (intent,inputs) => call('start_agent_task',{intent,instruction:'Inspect the public creation envelope.',
    idempotency_key:next('wire'),inputs:{runtime:'queue',...inputs}});
  const connection = await start('discover',{topic:'connect'});
  const connection_task_id = connection.serial.result.connection_task_id;
  assert.equal(connection.body.result.connection_task_id,connection_task_id);
  const choice = await start('create_model',{connection_task_id,code});
  const native = {connection_task_id,code,modeling_mode:'native_parametric',parameter_design:design};
  const bad = await start('create_model',{...native,parameter_design:{...design,parameters:{distribution:'gap',gap:-1}}});
  for (const cases of [choice,bad]) for (const row of Object.values(cases)) {
    const contract = row.result.control_contract.copy_along;
    assert.ok(row.presentation.projected);
    assert.equal(contract.parameter_rules.count.maximum,10000);
    assert.equal(contract.parameter_rules.distance.units,'mm');
    assert.deepEqual(contract.parameter_rules.gap,{minimum:0,units:'mm'});
    assert.ok(!Object.hasOwn(contract,'invariants_boundary'));
    assert.ok(row.result.full_result_artifact);
    assert.equal(row.result.full_result_artifact,row.presentation.full_result_artifact);
  }
  assert.equal(queue.builds,0);
  const parent = await start('create_model',native);
  const task_id = parent.serial.task_id;
  const refused = await call('submit_agent_task_input',{task_id,idempotency_key:next('wire-refuse'),input:{connection_task_id}});
  for (const row of Object.values(refused)) {
    assert.equal(row.error.code,'APPROVAL_REQUIRED');
    assert.equal(row.next_action.parent_task_id,task_id);
    assert.equal(row.next_action.submit_task_id,task_id);
    assert.equal(row.next_action.review_task_id,parent.serial.result.review_task_id);
  }
  assert.ok(!refused.body.next_action.approval_url);
  const review = await bridge.taskStore.getTask(parent.serial.result.review_task_id,{includePrivate:true});
  assert.equal(review.inputs.save_model,false);
  await bridge.approvalAuthority.recordTrustedDecision(review.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  const commit = await bridge.submit_agent_task_input({task_id:review.task_id,idempotency_key:next('wire-commit'),
    input:{session_contract:(await bridge.create_queue_handshake()).session_contract}});
  assert.equal(commit.task_state,'completed');
  const adopt = queue.adoptOpenModel;
  queue.adoptOpenModel = async () => ({...await adopt(),recursive_truncated:true});
  const pending = await call('resume_agent_task',{task_id});
  for (const row of Object.values(pending)) {
    assert.equal(row.result.native_status,'committed_unverified');
    assert.equal(row.result.native_generated,null);
    assert.deepEqual(row.next_action.arguments,{task_id});
  }
  queue.adoptOpenModel = async () => {
    const result = await adopt();
    result.recursive_index[0].native_procedure.output_edit_guard = {status:'changed',regeneration_allowed:false};
    return result;
  };
  const protectedOutput = await bridge.resume_agent_task({task_id});
  assert.equal(protectedOutput.result.native_status,'committed_unverified');
  assert.match(protectedOutput.result.delivery_card.output_protection.guidance,/Read-only.*native editing/);
  queue.adoptOpenModel = adopt;
  const verified = await call('resume_agent_task',{task_id});
  for (const row of Object.values(verified)) {
    const card = row.result.delivery_card;
    assert.equal(card.completion,'verified');
    assert.equal(card.evidence_level,'native_readback');
    assert.equal(card.root_path,'pid:101');
    assert.match(card.edit_location,/Entity Info/);
    assert.match(card.linked_changes,/sharing/);
    assert.ok(card.fixed);
    assert.equal(card.design_intent.verification,'declared_only');
    assert.equal(card.persistence.state,'memory_only');
    assert.equal(card.persistence.saved_by_task,false);
    assert.match(card.persistence.action,/Save As/);
  }
  assert.equal(queue.creationBuilds,1);
  assert.equal(queue.nativeBuilds,1);
}

async function verifyParameterCorrections() {
  const f=await makeFixture('preflight-correction');
  const {bridge,queue}=f;
  const fresh=async()=>(await bridge.create_queue_handshake()).session_contract;
  const raw=taskId=>bridge.taskStore.getTask(taskId,{includePrivate:true});
  const assertPreflight=(envelope,field,expectedRevision)=>{
    assert.equal(envelope.task_state,'awaiting_input',JSON.stringify(envelope.error));
    assert.equal(envelope.error?.code,'INVALID_ARGUMENT');
    assert.equal(envelope.result?.kind,'parameter_design_preflight_error');
    assert.equal(envelope.result.dispatch_state,'not_dispatched');
    assert.equal(envelope.result.geometry_created,false);
    assert.equal(envelope.result.native_generated,false);
    const issue=envelope.result.field_errors.find(item=>item.field===field);
    assert.ok(issue,JSON.stringify(envelope.result.field_errors));
    assert.ok(typeof issue.message==='string'&&issue.message.length>0);
    assert.equal(typeof envelope.result.correction.token,'string');
    assert.ok(envelope.result.correction.token.length>0);
    assert.ok(Number.isSafeInteger(envelope.result.correction.revision));
    if(expectedRevision!==undefined) assert.equal(envelope.result.correction.revision,expectedRevision);
    assert.deepEqual([...envelope.result.correction.allowed_fields].sort(),['code','modeling_mode','parameter_design']);
    assert.equal(envelope.result.correction.requires_new_idempotency_key,true);
    const controls=envelope.result.control_contract;
    assert.deepEqual(controls.copy_along.numeric_parameters,['count','distance','gap']);
    assert.ok(controls.copy_along.source_geometry_controls.includes('source geometry'));
    assert.ok(controls.copy_along.source_geometry_controls.includes('path'));
    return envelope.result.correction;
  };
  // Starting from user intent with an invalid all-instance scope cannot dispatch
  // a child or model write, and exposes an actionable bounded field contract.
  const badScope={...design,affected_scope:{target_id:'array',instance_policy:'all'}};
  const initial=await bridge.start_agent_task({intent:'create_model',instruction:'Create a natively editable array; preserve all existing roots.',idempotency_key:next('wrong-scope'),
    inputs:{runtime:'queue',modeling_mode:'native_parametric',parameter_design:badScope,session_contract:await fresh()}});
  const first=assertPreflight(initial,'/inputs/parameter_design/affected_scope/instance_policy');
  const scopeIssue=initial.result.field_errors.find(item=>item.field==='/inputs/parameter_design/affected_scope/instance_policy');
  assert.equal(scopeIssue.expected,'single');
  assert.ok(scopeIssue.choices.includes('single'));
  assert.equal(queue.builds,0);
  assert.ok(!(await raw(initial.task_id)).private?.parameter_creation);
  assert.ok(!(await raw(initial.task_id)).private?.creation);

  const invalidKey=next('empty-controls');
  const invalidInput={parameter_correction_token:first.token,parameter_design:{...design,editable_parameters:[]},code,session_contract:await fresh()};
  const invalid=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:invalidKey,input:invalidInput});
  const second=assertPreflight(invalid,'/inputs/parameter_design/editable_parameters',first.revision+1);
  assert.notEqual(second.token,first.token);
  assert.equal(queue.builds,0);
  const replay=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:invalidKey,input:invalidInput});
  assert.equal(replay.idempotent_replay,true);
  assert.equal(replay.result.correction.token,second.token);
  assert.equal(queue.builds,0);
  const conflicting=await refused(()=>bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:invalidKey,
    input:{...invalidInput,parameter_design:design}}));
  assert.equal(conflicting,'IDEMPOTENCY_CONFLICT');
  const rejectedSource=sha256Canonical((await raw(initial.task_id)).inputs);
  for(const token of [undefined,'fabricated-correction-token',first.token]) {
    const refusal=await refused(async()=>bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:next('invalid-token'),
      input:{...(token===undefined?{}:{parameter_correction_token:token}),parameter_design:design,code,session_contract:await fresh()}}));
    assert.ok(['INVALID_ARGUMENT','PLAN_HASH_MISMATCH','TASK_STATE_CONFLICT'].includes(refusal),refusal);
    assert.equal(sha256Canonical((await raw(initial.task_id)).inputs),rejectedSource,'invalid/stale token cannot replace input');
    assert.equal(queue.builds,0);
  }
  // Approval on a different valid plan never authorizes this corrected plan.
  const olderCode=code.replaceAll('Array','Other plan array').replace('"origin":[0,0,0]','"origin":[1000,0,0]');
  const older=await bridge.start_agent_task({intent:'create_model',instruction:'A separate plan owns its own review.',idempotency_key:next('other-plan'),
    inputs:{runtime:'queue',modeling_mode:'native_parametric',parameter_design:design,code:olderCode,session_contract:await fresh()}});
  const olderState=await raw(older.task_id);
  const olderReview=await raw(olderState.private.parameter_creation.review_task_id);
  await bridge.approvalAuthority.recordTrustedDecision(olderReview.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});

  const correctedKey=next('valid-correction');
  const correctedInput={parameter_correction_token:second.token,parameter_design:design,code,session_contract:await fresh()};
  const corrected=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:correctedKey,input:correctedInput});
  assert.equal(corrected.task_id,initial.task_id);
  let state=await raw(initial.task_id);
  assert.equal(state.result.stage,'inputs_created_native_pending',JSON.stringify(state.result));
  assert.equal(queue.creationBuilds,2);
  assert.equal(queue.nativeBuilds,0);
  const creationTaskId=state.private.parameter_creation.creation_task_id;
  const reviewTaskId=state.private.parameter_creation.review_task_id;
  const correctedReplay=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:correctedKey,input:correctedInput});
  assert.equal(correctedReplay.idempotent_replay,true);
  assert.equal(queue.creationBuilds,2);

  const crossApproval=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:next('cross-plan-approval'),input:{session_contract:await fresh()}});
  assert.equal((await raw(reviewTaskId)).last_error.code,'APPROVAL_REQUIRED',JSON.stringify(crossApproval));
  assert.equal(queue.nativeBuilds,0);
  // Only approval bound to this corrected plan can complete its native root.
  const originalReview=await raw(reviewTaskId);
  await bridge.approvalAuthority.recordTrustedDecision(originalReview.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  const frozenCorrection=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:next('approved-correction'),
    input:{parameter_correction_token:second.token,parameter_design:{...design,parameters:{distribution:'count',count:6}},code,session_contract:await fresh()}});
  assert.equal(frozenCorrection.error.code,'INVALID_ARGUMENT');
  state=await raw(initial.task_id);
  assert.equal(state.private.parameter_creation.creation_task_id,creationTaskId);
  assert.equal(state.private.parameter_creation.review_task_id,reviewTaskId);
  assert.equal(queue.creationBuilds,2);
  assert.equal(queue.nativeBuilds,0);
  const finished=await bridge.submit_agent_task_input({task_id:initial.task_id,idempotency_key:next('corrected-apply'),input:{session_contract:await fresh()}});
  assert.equal(finished.task_state,'completed',JSON.stringify(finished.error));
  state=await raw(initial.task_id);
  assert.equal(state.result.native_generated,true);
  assert.equal(state.result.actual_controls.count,3);
  assert.equal(state.private.parameter_creation.creation_task_id,creationTaskId);
  assert.equal(state.private.parameter_creation.review_task_id,reviewTaskId);
  assert.equal(queue.creationBuilds,2,'the correction creates one new input root beside the prior plan');
  assert.equal(queue.nativeBuilds,1);

  // Stop at a real durable boundary: the correction is accepted and sealed,
  // but no input child journal exists. Only this test fixture intercepts the
  // write return; product error handling and geometry are otherwise unchanged.
  const interrupted=await makeFixture('preflight-checkpoint');
  const draft=await interrupted.bridge.start_agent_task({intent:'create_model',instruction:'Resume the accepted correction checkpoint.',idempotency_key:next('checkpoint-draft'),
    inputs:{runtime:'queue',modeling_mode:'native_parametric',parameter_design:badScope,session_contract:(await interrupted.bridge.create_queue_handshake()).session_contract}});
  const stop=new Error('Offline simulated process stop after accepted preflight persistence.');
  const store=interrupted.bridge.taskStore,gateway=interrupted.bridge.agentGateway;
  const update=store.update.bind(store),handleError=gateway.handleTaskError.bind(gateway);
  store.update=async(taskId,patch)=>{
    const result=await update(taskId,patch);
    if(taskId===draft.task_id&&patch.private?.parameter_design_preflight?.status==='accepted'&&!patch.private?.parameter_creation) throw stop;
    return result;
  };
  gateway.handleTaskError=async(task,error)=>{if(error===stop)throw error;return handleError(task,error);};
  try {
    await assert.rejects(interrupted.bridge.submit_agent_task_input({task_id:draft.task_id,idempotency_key:next('checkpoint-correct'),
      input:{parameter_correction_token:draft.result.correction.token,parameter_design:design,code,session_contract:(await interrupted.bridge.create_queue_handshake()).session_contract}}),error=>error===stop);
  } finally {store.update=update;gateway.handleTaskError=handleError;}
  const checkpoint=await store.getTask(draft.task_id,{includePrivate:true});
  assert.equal(checkpoint.state,'understanding');
  assert.equal(checkpoint.private.parameter_design_preflight.status,'accepted');
  assert.ok(!checkpoint.private.parameter_creation);
  assert.ok(!checkpoint.private.creation);
  assert.equal(interrupted.queue.builds,0);
  const checkpointResumed=await interrupted.bridge.resume_agent_task({task_id:draft.task_id});
  assert.equal(checkpointResumed.task_state,'awaiting_input',JSON.stringify(checkpointResumed.error));
  const resumedState=await store.getTask(draft.task_id,{includePrivate:true});
  assert.equal(resumedState.result.stage,'inputs_created_native_pending');
  assert.equal(interrupted.queue.creationBuilds,1);
  assert.equal(interrupted.queue.nativeBuilds,0);
  const resumedReview=await store.getTask(resumedState.private.parameter_creation.review_task_id,{includePrivate:true});
  await interrupted.bridge.approvalAuthority.recordTrustedDecision(resumedReview.result.approval_challenge,
    {decision:'approved',user_id:'offline-test-user',channel:'local-approval-host.v1',confirmed:true});
  const checkpointDone=await interrupted.bridge.submit_agent_task_input({task_id:draft.task_id,idempotency_key:next('checkpoint-apply'),
    input:{session_contract:(await interrupted.bridge.create_queue_handshake()).session_contract}});
  assert.equal(checkpointDone.task_state,'completed',JSON.stringify(checkpointDone.error));
  assert.equal(checkpointDone.result.actual_controls.count,3);
  await interrupted.bridge.resume_agent_task({task_id:draft.task_id});
  assert.equal(interrupted.queue.creationBuilds,1);
  assert.equal(interrupted.queue.nativeBuilds,1);

  // The bounded correction route must not reopen an unrelated static DSL error.
  const ordinary=await makeFixture('preflight-unbranded');
  const malformed=await ordinary.bridge.start_agent_task({intent:'create_model',instruction:'Keep ordinary invalid DSL behavior unchanged.',idempotency_key:next('ordinary-invalid'),
    inputs:{runtime:'queue',modeling_mode:'static_geometry',code:'{',session_contract:(await ordinary.bridge.create_queue_handshake()).session_contract}});
  assert.equal(malformed.task_state,'failed');
  assert.equal(malformed.error.code,'INVALID_ARGUMENT');
  assert.ok(!malformed.result?.correction);
  assert.ok(!(await ordinary.bridge.taskStore.getTask(malformed.task_id,{includePrivate:true})).private?.parameter_design_preflight);
  assert.equal(ordinary.queue.builds,0);

  // Once an input child is dispatched, even a known zero-write policy refusal
  // cannot reopen its parent as an editable preflight draft.
  const dispatched=await makeFixture('preflight-dispatched',{queueMutation:false});
  const dispatchedParent=await dispatched.bridge.start_agent_task({intent:'create_model',instruction:'Keep a dispatched source immutable after policy refusal.',idempotency_key:next('dispatched'),
    inputs:{runtime:'queue',code,modeling_mode:'native_parametric',parameter_design:design,session_contract:(await dispatched.bridge.create_queue_handshake()).session_contract}});
  const dispatchedState=await dispatched.bridge.taskStore.getTask(dispatchedParent.task_id,{includePrivate:true});
  assert.ok(dispatchedState.private.parameter_creation.creation_task_id);
  assert.equal(dispatched.queue.builds,0);
  const dispatchedSource=sha256Canonical(dispatchedState.inputs);
  const dispatchedRefusal=await dispatched.bridge.submit_agent_task_input({task_id:dispatchedParent.task_id,idempotency_key:next('dispatched-correct'),
    input:{parameter_correction_token:second.token,parameter_design:{...design,parameters:{distribution:'count',count:8}},code}});
  assert.equal(dispatchedRefusal.error.code,'INVALID_ARGUMENT');
  const dispatchedAfter=await dispatched.bridge.taskStore.getTask(dispatchedParent.task_id,{includePrivate:true});
  assert.equal(dispatchedAfter.private.parameter_creation.creation_task_id,dispatchedState.private.parameter_creation.creation_task_id);
  assert.equal(sha256Canonical(dispatchedAfter.inputs),dispatchedSource);
  assert.equal(dispatched.queue.builds,0);

  for(const [name,inputs,field] of [
    ['empty-controls',{code,parameter_design:{...design,editable_parameters:[]}},'/inputs/parameter_design/editable_parameters'],
    ['missing-dsl',{parameter_design:design},'/inputs/code']
  ]) {
    const separate=await makeFixture('preflight-'+name);
    const task=await separate.bridge.start_agent_task({intent:'create_model',instruction:'Discover and correct native design inputs before modeling.',idempotency_key:next(name),
      inputs:{runtime:'queue',modeling_mode:'native_parametric',...inputs,session_contract:(await separate.bridge.create_queue_handshake()).session_contract}});
    assertPreflight(task,field);
    assert.equal(separate.queue.builds,0);
    assert.ok(!(await separate.bridge.taskStore.getTask(task.task_id,{includePrivate:true})).private?.parameter_creation);
  }
}

async function makeFixture(name,{hostVersion='27.0.267',available=true,guard=true,queueMutation=true}={}) {
  const directory=path.join(root,name);
  await fs.mkdir(directory,{recursive:true});
  const mock=new MockRuntime({sessionPath:path.join(directory,'geometry.json')});
  const queue=new QueueFixture(mock,directory,{hostVersion,available,guard});
  const bridge=new SketchUpBridge({queueRuntime:queue,mock:{sessionPath:path.join(directory,'mock.json')},
    agentContract:{rootDir:path.join(directory,'tasks')},approval:{stateDir:path.join(directory,'approvals')},sessionContract:{stateDir:path.join(directory,'sessions')},
    executionPolicy:{allowed_runtimes:['mock','queue'],allow_queue_mutation:queueMutation,allow_direct_expert_queue_mutation:false,auto_approve_risks:[]}});
  await queue.initialize();
  return {queue,bridge};
}

function QueueFixture(mock,directory,{hostVersion,available,guard}) {
  this.revision=0;this.builds=0;this.creationBuilds=0;this.nativeBuilds=0;this.natives=new Map();this.outputGuard=guard;this.controls=[];this.explodedControls=new Set();
  this.documentId=`offline-${path.basename(directory)}-document`;this.sessionId=`offline-${path.basename(directory)}-session`;
  const identity=()=>({document_id:this.documentId,source_path:path.join(directory,'fixture.skp')});
  let baseline;
  this.initialize=async()=>{baseline=(await mock.inspectModel({includeSnapshot:true})).snapshot;};
  const revision=()=>sha256Canonical({fixture:'parameter-design',revision:this.revision,natives:[...this.natives],document:this.documentId});
  const snapshot=()=>{
    const s=structuredClone(baseline);
    s.instances=(s.instances||[]).map((row,index)=>({...row,persistent_id:String(101+index),native_procedure:structuredClone(this.natives.get(`pid:${101+index}`)||null)}));
    return {...s,model_revision:revision(),model_revision_complete:true};
  };
  this.getCapabilities=async()=>({...getRuntimeCapabilities('queue'),plugin:{sketchup_version:hostVersion},native_procedures:{version:'native-procedures.v1',api_available:available,
    supported_types:available?['copy_along','follow_me','solid_tools']:[],registered_families:[],length_units:'mm',instance_policies:['single','all'],
    ...(this.outputGuard?{output_edit_guard:'native-output-baseline.v1'}:{})},creation_scope:{version:'creation-scope.v1',atomic_absence_validation:true}});
  this.diagnostics=async()=>({kind:'queue_diagnostics',queue_state:'idle',requests:[],processing:[]});
  this.getSessionState=async()=>({...getRuntimeCapabilities('queue'),kind:'queue_session_state',runtime:'queue',session_id:this.sessionId,document_id:this.documentId,
    model_identity:identity(),model_revision:revision(),model_revision_complete:true,model_revision_total_seen:1,model_revision_indexed:1,
    model_revision_strategy:getRuntimeCapabilities('queue').model_revision.strategy,model_revision_unique_entity_limit:getRuntimeCapabilities('queue').model_revision.unique_entity_limit,
    model_modified:this.revision>0,plugin_version:'0.5.1',queue_state:'idle'});
  this.createFreshHandshakeProbe=()=>this.getSessionState();
  this.withExclusiveAccess=async callback=>callback();
  this.assertIdleForMutation=async()=>{};
  this.withMutationGuard=async(guard,callback)=>{this.mutationGuard=guard;try{return await callback();}finally{this.mutationGuard=null;}};
  this.inspectModel=async()=>({kind:'inspect_model',runtime:'queue',snapshot:snapshot(),model_info:modelInfoFromSnapshot(snapshot(),{runtime:'queue',sourcePath:identity().source_path}),selection:[]});
  this.getModelInfo=async()=>(await this.inspectModel()).model_info;
  this.adoptOpenModel=async()=>{
    const entities=snapshot().instances.map(row=>({...row,entity_type:'component_instance',edit_scope:'top_level',editable:true,reference:row.id,
      allowed_operations:['rename','replace_component_definition','explode_entity'],effective_locked:false}));
    const recursive_index=entities.map(({id,...entry},index)=>({...entry,entity_path:`pid:${entry.persistent_id}`,affected_instance_count:1,shared_definition:false,
      entity_definition_persistent_id:String(1001+index),entity_definition_occurrence_count:1}));
    for(const control of this.controls) if(!this.explodedControls.has(control.entity_path)) recursive_index.push({...control});
    assert.ok(recursive_index.every(row=>!Object.hasOwn(row,'id')&&typeof row.reference==='string'),'live recursive entries use reference, not id');
    if(this.sharedOutside && recursive_index.length) recursive_index.push({...recursive_index[0],reference:'existing-sibling',persistent_id:'999',entity_path:'pid:999'});
    return {kind:'adopt_open_model',runtime:'queue',read_only:true,model_identity:identity(),document_id:this.documentId,session_id:this.sessionId,
      model_revision:revision(),model_revision_complete:true,model_revision_total_seen:entities.length,model_revision_indexed:entities.length,
      model_info:await this.getModelInfo(),snapshot:snapshot(),entities,recursive_index,recursive:true,recursive_truncated:false,recursive_total_seen:entities.length};
  };
  this.setSelection=async()=>({kind:'set_selection',runtime:'queue',selection:[]});
  this.getSelection=async()=>({kind:'get_selection',runtime:'queue',selection:[]});
  this.buildModel=async value=>{
    assert.ok(this.mutationGuard,'Gateway establishes a native transport guard');
    assert.equal(this.mutationGuard.model_revision,revision(),'guard binds the actual fixture revision');
    const document=JSON.parse(value);let results=[];
    if(document.operations.some(op=>op.op.startsWith('native_procedure_'))) {
      for(const op of document.operations) {
        if(op.op==='explode_entity') { assert.equal(op.instance_policy,'definition_wide'); this.explodedControls.add(op.entity_path); continue; }
        assert.equal(op.instance_policy,'single');
        const target=op.entity_path;
        assert.ok(snapshot().instances.some(row=>`pid:${row.persistent_id}`===target));
        if(op.op==='native_procedure_attach') this.natives.set(target,{procedure_type:op.procedure_type,type_source:'bridge_marker',mutable:true,parameters:structuredClone(op.parameters),
          control_summary:{entities:[{entity_type:'edge'}],truncated:false},output_summary:{entity_count:op.parameters.count},output_edit_guard:{version:'native-output-baseline.v1',status:'unchanged',regeneration_allowed:true}});
        else if(op.op==='native_procedure_update') this.natives.set(target,{...this.natives.get(target),parameters:{...this.natives.get(target).parameters,...op.parameters},output_summary:{entity_count:op.parameters.count??this.natives.get(target).parameters.count}});
        else assert.fail(`Unexpected native fixture operation ${op.op}`);
        results.push({operation:op.op,native_procedure:structuredClone(this.natives.get(target)),entity_path_after:target});
      }
      this.nativeBuilds++;
    } else {
      baseline=await mock.buildModel(value);this.creationBuilds++;
      for(const definition of document.operations.filter(op=>op.op==='component_definition')) for(const op of definition.operations||[]) {
        if(op.op!=='curve') continue;
        this.controls.push({reference:op.id,name:op.name||op.id,persistent_id:'201',entity_path:'pid:101.201',entity_type:'group',parent_entity_path:'pid:101',
          edit_scope:'component_definition',editable:true,effective_locked:false,allowed_operations:['explode_entity'],affected_instance_count:1,shared_definition:false,
          entity_definition_persistent_id:'2001',entity_definition_occurrence_count:1});
      }
    }
    this.revision++;this.builds++;
    if(results.length?this.loseNativeReply:this.loseCreationReply) { const error=new Error('Offline fixture lost the committed reply.'); error.queue_request={method:'build_model',request_id:'offline-lost-reply',observed_response:false}; throw error; }
    return {...snapshot(),...(results.length?{native_procedure_results:results}:{}),mutation_receipt:{version:'mutation-receipt.v1',kind:'sketchup_mutation_receipt',operation:'build_model',commit_state:'committed',committed_at:new Date().toISOString()}};
  };
}
