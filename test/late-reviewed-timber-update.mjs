import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SketchUpBridge } from '../src/bridge.mjs';
import { QueueRuntime } from '../src/queue-runtime.mjs';
import { existingModelEditPlanHash, EXISTING_MODEL_EDIT_PLAN_VERSION } from '../src/existing-model-editing.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from '../src/model-identity.mjs';
import { reviewedTimberRootUpdate } from '../src/native-procedures.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'late-reviewed-hall-'));
const queue = new QueueRuntime({queueDir: path.join(dir, 'queue'), responseDir: path.join(dir, 'responses')});
const bridge = new SketchUpBridge({agentContract: {rootDir: path.join(dir, 'tasks')}, queueRuntime: queue});
const store = bridge.taskStore;
const revision = letter => 'sha256:' + letter.repeat(64);
const start = Date.now() - 2000;
const taskId = 'task_00000000-2222-4333-8444-123456789abc';
const requestId = '923-' + (start + 500) + '-11111111-2222-4333-8444-555555555555';
const op = {op:'native_procedure_update', entity_path:'pid:1', instance_policy:'single', procedure_type:'alma.timber.yf_dian.hall',
  parameters:{side_bay_pairs:2}};
const row = {path:'pid:1', entity_path:'pid:1', parent_entity_path:null, path_segments:[{entity_type:'component_instance',persistent_id:'1',reference:'hall'}],
  id:'hall', reference:'hall', persistent_id:'1', entity_type:'component_instance', entity_definition_name:'Hall', definition_name:'Hall',
  entity_definition_persistent_id:'41', entity_definition_occurrence_count:1, geometry_summary:{type:'assembly_merkle',version:1,
    subtree_digest:revision('e'),expanded_count:9,leaf_entities_materialized:false}};
const before = {kind:'adopt_open_model',runtime:'queue',read_only:true,session_id:'original-session',document_id:'original-doc',
  model_identity:{runtime_object_id:'1',source_path:'/fixture/hall.skp'},model_revision:revision('a'),model_revision_complete:true,
  model_revision_total_seen:9,model_revision_indexed:9,assembly_projection_complete:true,recursive_projection:'assembly-merkle.v2',
  recursive:true,recursive_truncated:false,recursive_root_paths:['pid:1'],recursive_index:[row],entities:[row],recursive_total_seen:1,
  assembly_summary_depth:2,occurrence_contract:'canonical-assembly-path.v2',snapshot:{groups:[],instances:[],materials:[],tags:[],scenes:[],component_definitions:['Hall']}};
const plan = {kind:'existing_model_edit_plan',version:EXISTING_MODEL_EDIT_PLAN_VERSION,compile_permission:'ready_for_review',
  runtime:'queue',task_id:taskId,plan_id:'late-test',model_key:modelKeyForIdentity(modelIdentityForAdoption(before)),
  model_revision:before.model_revision,risk_level:'S3',targets:[{entity_path:op.entity_path}],dsl_document:{operations:[op]},
  execution_contract:{save_model:false,capture_view:false},target_validation:{mode:'assembly_merkle',complete:true,truncated:false,
    projection_version:'assembly-merkle.v2',recursive_root_paths:['pid:1']}};
plan.plan_hash = existingModelEditPlanHash(plan);
const session = {document_id:before.document_id,session_id:before.session_id,model_revision:before.model_revision};
const input = {session_contract:session};
const responsePath = path.join(queue.responseDir, requestId + '.json');
const baselinePath = path.join(store.rootDir, 'task-artifacts', taskId, 'prepare', 'adoption-index.json');
const reviewPath = path.join(store.rootDir, 'task-artifacts', taskId, 'apply', 'review-decision.json');
const error = {code:'MUTATION_EXECUTION_FAILED',details:{outcome_unknown:true,queue_request:{method:'build_model',request_id:requestId,observed_response:false}}};
const failed = {kind:'agent_task',task_id:taskId,task_version:6,state:'failed',last_error:error,intent:'reviewed_existing_model_edit',
  inputs:{runtime:'queue',timeout_ms:900000},history:[{reason:'reviewed_edit_execution_started',at:new Date(start).toISOString()}],
  artifacts:[{label:'adoption_index',handle:'baseline'}],private:{existing_edit_plan:plan,artifact_paths:{baseline:baselinePath}}};
const native = {operation:op.op,instance_policy:'single',entity_path_before:'pid:1',entity_path_after:'pid:1',persistent_id_before:'1',
  persistent_id_after:'1',affected_paths_before:['pid:1','pid:2'],affected_paths_after:['pid:1'],
  native_procedure:{mutable:true,procedure_type:op.procedure_type,parameters:op.parameters}};
const receipt = {kind:'sketchup_mutation_receipt',version:'mutation-receipt.v1',operation:'Alma Build Model',
  commit_state:'committed',committed_at:new Date(start+900).toISOString()};
const writeJson = (file,data) => fs.writeFile(file,JSON.stringify(data));
const respond = row => writeJson(responsePath,{result:{model_revision_complete:true,model_revision:revision('b'),
  mutation_receipt:receipt,native_procedure_results:[row]}});
const resume = () => bridge.resume_agent_task({task_id:taskId});
const submit = () => bridge.submit_agent_task_input({task_id:taskId,idempotency_key:'original-key',input});
let hostReads = 0;
const wireCalls = [];
queue.call = async method => {wireCalls.push(method);assert.fail('Unexpected native queue dispatch: '+method);};
try {
  await Promise.all([fs.mkdir(path.dirname(baselinePath),{recursive:true}),fs.mkdir(path.dirname(reviewPath),{recursive:true}),fs.mkdir(queue.responseDir)]);
  await writeJson(baselinePath,before);
  const review = {status:'approved',plan_id:plan.plan_id,reviewer:'tester',authorization_mode:'trusted_fixture',approved_at:new Date(start-1000).toISOString(),
    authorization:{mode:'trusted_fixture',approved_by:'tester'}};
  await writeJson(reviewPath, review);
  await store.writeTask({...failed,state:'approved',last_error:null});
  let submissions = 0;
  bridge.agentGateway.executeReviewedExistingEdit = async (task, received) => {
    assert.deepEqual(received,input);
    submissions++;
    await store.transition(task.task_id,'executing',{reason:'reviewed_edit_execution_started'});
    const timeout = new Error('Original fixture native dispatch timed out.');
    timeout.queue_request = error.details.queue_request;
    throw timeout;
  };
  const timedOut = await submit();
  assert.equal(timedOut.error?.code,'MUTATION_EXECUTION_FAILED');
  assert.deepEqual(timedOut.next_action,{action:'resume_agent_task',task_id:taskId});
  const recorded = await store.getTask(taskId,{includePrivate:true});
  assert.equal(recorded.state,'failed');assert.deepEqual(recorded.private.late_timber_session,session);
  const claimId = path.basename(store.idempotencyPath('original-key'),'.json');
  assert.equal(recorded.private.late_timber_claim_id,claimId);
  await store.writeTask(failed); // Independent coverage of pre-upgrade tasks lacking the pointer.
  const records = [{...native,entity_path_before:'pid:2'},{...native,entity_path_after:'pid:2',affected_paths_after:['pid:2'],persistent_id_after:'2'},
    {...native,affected_paths_after:['pid:1','pid:2']},{...native,native_procedure:{...native.native_procedure,parameters:{side_bay_pairs:1}}}];
  for (const other of records) {
    await respond(other);
    const rejected = await resume();
    assert.equal(rejected.ok,false);assert.equal(rejected.task_state,'failed');
    await fs.access(responsePath);
    assert.equal(await store.loadTaskMutationReceipt(taskId,{allowMissing:true}),null);
  }
  await respond(native);
  for (const patch of [{document_id:'different-tab'},{session_id:'another-session'},{model_revision:revision('c')}]) {
    await store.writeTask({...failed,private:{...failed.private,late_timber_claim_id:claimId,
      late_timber_session:{...session,...patch}}});
    assert.equal((await resume()).error?.code,'MUTATION_RECEIPT_INVALID');
    await fs.access(responsePath);
  }
  await store.writeTask(failed); // Old releases had no claim pointer and kept the session only in the prepared adoption.
  assert(!reviewedTimberRootUpdate({...plan,targets:[{entity_path:'pid:2'}]}));
  assert(!reviewedTimberRootUpdate({...plan,dsl_document:{operations:[op,op]}}));
  for (const patch of [{procedure_type:'copy_along'},{entity_path:'pid:1.52'},{instance_policy:'all'}])
    assert(!reviewedTimberRootUpdate({...plan,dsl_document:{operations:[{...op,...patch}]}}));
  const first = await resume();
  assert.equal(first.task_state,'verifying',JSON.stringify(first.error));assert.equal(first.ok,true);
  const durable = await store.loadTaskMutationReceipt(taskId);
  const identical = await submit();
  assert.equal(identical.ok,true,JSON.stringify(identical.error));assert.equal(identical.task_state,'verifying');
  assert.deepEqual(await store.loadTaskMutationReceipt(taskId),durable);
  await assert.rejects(fs.access(responsePath),{code:'ENOENT'});
  for (const [change,code] of [[{model_revision:revision('c')},'MODEL_REVISION_MISMATCH'],
    [{document_id:'different-tab'},'MODEL_IDENTITY_MISMATCH'],[{session_id:'another-session'},'MODEL_IDENTITY_MISMATCH']]) {
    bridge.adopt_open_model=async options=>{assert(options.read_only);hostReads++;return structuredClone({...before,model_revision:revision('b'),...change});};
    const stopped=await resume();
    assert.equal(stopped.task_state,'verifying');
    assert.equal(stopped.error?.code,code,JSON.stringify(stopped.error));
  }
  assert.equal(hostReads,3);assert.equal(submissions,1);assert.deepEqual(wireCalls,[]);
  console.log('Late approved root update: rejected wrong targets, parameters, document/session and revisions; preserved one signed commit, no mutation replay.');
} finally {await fs.rm(dir,{recursive:true,force:true});}
