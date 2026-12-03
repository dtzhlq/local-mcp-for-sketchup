import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SketchUpBridge } from '../src/bridge.mjs';
import { AgentGateway } from '../src/agent-gateway.mjs';
import { sha256Canonical } from '../src/agent-contract.mjs';
import { buildModelGraph } from '../src/model-graph.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from '../src/model-identity.mjs';
import { compileModelAccessibilityTask } from '../src/model-accessibility-tasks.mjs';
import { captureDefinitionParameterSource } from '../src/model-accessibility-parameter-edit.mjs';
import { indexCapturedParameterSource, parameterSourceDocumentBinding } from '../src/model-accessibility-parameter-discovery.mjs';
import { nativeUpgradeForMember } from '../src/traditional-timber/native-upgrade.mjs';
import { GENERIC_NATIVE_ROOT, genericNativeId } from '../src/traditional-timber/native-generic.mjs';
import { YF_NATIVE_ROOT } from '../src/traditional-timber/native-yf-dian.mjs';
import { yfRuleBinding } from '../src/traditional-timber/yf-rules.mjs';
import { validateNativeProcedureOperation } from '../src/native-procedures.mjs';
import { houseUnitTask } from '../src/traditional-timber/examples.mjs';
import { existingModelEditExecutionTargetValidationPolicy, validateExistingModelEditOperations, verifyAssemblyReplacementReadback } from '../src/existing-model-editing.mjs';
import { prepareNativeTimberUpgrade } from '../src/traditional-timber/native-upgrade.mjs';
import { nativeUpgradeMembers, previewNativeTimberSelection } from '../src/traditional-timber/native-upgrade-selection.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'timber-selection-'));
try {
  const taskId='task_11111111-1111-4111-8111-111111111111', task=houseUnitTask('selection-house');
  const compiled=compileModelAccessibilityTask(task).bundle;
  const rootOp=compiled.dsl.operations.find(op=>op.op==='component_instance');
  const childOps=compiled.dsl.operations.find(op=>op.name===rootOp.definition).operations.filter(op=>op.op==='component_instance');
  const identityMap = Object.fromEntries([rootOp,...childOps].map(op=>[op.id,op.id]));
  const transform=[1,0,0,0,0,1,0,0,0,0,1,0,10,20,30,1];
  const digest=letter=>'sha256:'+letter.repeat(64);
  const segment=(op,pid)=>({entity_type:'component_instance',persistent_id:String(pid),reference:op.id});
  const row=(op,pid,parent=null)=>({entity_path:parent?'pid:1.'+pid:'pid:1', parent_entity_path:parent?'pid:1':null,
    persistent_id:String(pid), entity_type:'component_instance', id:op.id, reference:op.id,
    path_segments:parent?[segment(rootOp,1),segment(op,pid)]:[segment(op,pid)],
    entity_definition_name:op.definition,entity_definition_persistent_id:String(pid+100),
    entity_definition_occurrence_count:2,shared_definition:true,affected_instance_count:2,
    native_procedure:null,world_transform:transform,material:'inherited-oak-override',editable:true,edit_scope:'instance_path',
    geometry_summary:{type:'assembly_merkle',version:1,subtree_digest:digest('a'),expanded_count:2,leaf_entities_materialized:false}});
  const root=row(rootOp,1), rows=[root,...childOps.map((op,index)=>row(op,index+2,root))];
  const window=rows.find(n=>n.reference===task.id+'-window');
  const door=rows.find(n=>n.reference===task.id+'-board-door');
  const report={kind:'adopt_open_model',runtime:'queue',read_only:true,session_id:'fixture-session',document_id:'fixture-document',
    model_identity:{runtime_object_id:'fixture'}, model_revision:digest('a'),model_revision_complete:true,
    model_revision_total_seen:20,model_revision_indexed:20,recursive:true,recursive_index:rows,
    recursive_root_paths:['pid:1'],recursive_total_seen:rows.length,recursive_truncated:false,
    recursive_projection:'assembly-merkle.v2',occurrence_contract:'canonical-assembly-path.v2',
    assembly_summary_depth:2,assembly_projection_complete:true,entities:[root],
    snapshot:{groups:[],instances:[root],materials:[],tags:[],scenes:[]}};
  const modelKey=modelKeyForIdentity(modelIdentityForAdoption(report));
  const record=captureDefinitionParameterSource({creationTaskId:taskId,modelKey,modelGraph:buildModelGraph(report),
    sourceTask:task,identityMap,materialMap:{Detail_Oak:'captured-oak'},creationDocument:compiled.dsl});
  const stored={task_id:taskId,intent:'create_model',private:{creation:{parameter_source:record,
    parameter_edit_support:{baseline_captured:true},parameter_source_document_binding:parameterSourceDocumentBinding(report)}}};
  const tasks=new Map([[taskId,stored]]);
  const store={rootDir:dir,mutationReceiptLedger:{sign:async input=>sha256Canonical({fixture:input})},getTask:async id=>{
    assert.ok(tasks.has(id),'only source ids from this document may be loaded'); return structuredClone(tasks.get(id));}};
  await indexCapturedParameterSource({taskStore:store,task:stored});
  let selection=[window.entity_path+'.123',door.entity_path,'pid:999'];
  const bridge={executionPolicy:{resource_limits:{max_recursive_entities:5000}},
    get_capabilities:async()=>({runtime:{native_procedures:{registered_families:[{id:'alma.timber.lattice_window',version:1}]}}}),
    adopt_open_model:async opts=>{
      assert.equal(opts.read_only,true);assert.equal(opts.assembly_projection,true);
      if(opts.recursive) assert.deepEqual(opts.recursive_roots,['pid:1']);
      return structuredClone({...report,...(opts.include_selection_paths?{selection_count:selection.length,
        selected_occurrences:selection.map(entity_path=>({entity_path,entity_type:'ComponentInstance'}))}:{})});
    }};
  const gw={bridge,taskStore:store};
  const discover=()=>previewNativeTimberSelection(gw,{runtime:'queue',timber_upgrade:{selection:'current'}});
  store.transition=async (_id,state,{patch})=>({state,...patch});
  const gateway=new AgentGateway({bridge,taskStore:store});
  const preflight=await gateway.runIntent({task_id:'fixture-preview',intent:'preflight_model',inputs:{runtime:'queue',timber_upgrade:{selection:'current'}}});
  assert.equal(preflight.state,'completed');
  assert.equal(preflight.result.kind,'native_timber_selection_preview');
  const result=await discover();
  assert.equal(result.convertible_count,1,JSON.stringify(result));
  const [candidate]=result.selections[0].candidates;
  assert.equal(candidate.entity_path,window.entity_path);
  assert.equal(candidate.occurrence.definition_occurrences,2);
  assert.deepEqual(candidate.occurrence.world_transform,transform);
  assert.equal(candidate.occurrence.assigned_material,'inherited-oak-override');
  assert.equal(result.selections[1].candidates[0].convertible,false);
  assert.equal(result.selections[2].code,'SOURCE_NOT_RECORDED');
  assert.equal((await prepareNativeTimberUpgrade(gw,candidate.reviewed_inputs)).operations[0].entity_path,window.entity_path);
  const legacy=structuredClone(candidate.reviewed_inputs);delete legacy.timber_upgrade.expected;
  assert.equal((await prepareNativeTimberUpgrade(gw,legacy)).binding.member.entity_path,window.entity_path);
  selection=['pid:1'];
  const rootPreview=(await discover()).selections[0];
  assert.equal(rootPreview.candidates[0].part_id,'@root');
  assert.ok(rootPreview.candidates.some(c=>c.part_id==='window' && c.convertible));
  const yfEntry={...record.entries[0],source:{kind:'common_task',task:{kind:'traditional_timber',id:task.id}}};
  assert.ok(nativeUpgradeMembers(yfEntry,buildModelGraph(report)).some(m=>m.part_id==='window' && m.entity_path===window.entity_path));

  const rootFamily=GENERIC_NATIVE_ROOT;
  const families=[...new Set(task.assembly.assemblies.map(member=>genericNativeId(member.family)))];
  bridge.get_capabilities=async()=>({runtime:{native_procedures:{timber_root_upgrade:'timber-root-upgrade.v1',registered_families:[
    ...['alma.timber.lattice_window',rootFamily,...families].map(id=>({id,version:1}))]}}});
  const priorCapabilities=bridge.get_capabilities;
  bridge.get_capabilities=async()=>{
    const result=await priorCapabilities(); result.runtime.native_procedures.timber_member_upgrade='timber-member-upgrade.v1';
    const panel=result.runtime.native_procedures.registered_families.find(f=>f.id==='alma.timber.generic.joinery_panel');
    panel.parameters={width_mm:{type:'number',unit:'mm'},height_mm:{type:'number',unit:'mm'},open_angle_deg:{type:'number',unit:'degrees'}};
    return result;
  };
  selection=[door.entity_path];
  const boardMember=(await discover()).selections[0].candidates[0];
  assert.equal(boardMember.convertible,true,JSON.stringify(boardMember));
  const boardPlan=await prepareNativeTimberUpgrade(gw,boardMember.reviewed_inputs);
  const board=boardPlan.operations[0];
  assert.equal(board.procedure_type,'alma.timber.generic.joinery_panel');
  assert.equal(board.entity_path,door.entity_path);
  assert.deepEqual(board.parameters,{width_mm:1800,height_mm:2200,open_angle_deg:90});
  assert.deepEqual(board.timber_source.member,{part_id:task.id+'-board-door',placement_path:[task.id+'-board-door'],slot:'board-door'});
  assert.equal(validateNativeProcedureOperation(board),true);
  assert.throws(()=>validateNativeProcedureOperation({...board,entity_path:root.entity_path}));
  assert.throws(()=>validateNativeProcedureOperation({...board,procedure_type:'alma.timber.yf_dian.member.column'}));
  selection=['pid:1'];
  const whole=(await discover()).selections[0].candidates.find(c=>c.part_id==='@root');
  assert.equal(whole.convertible,true);
  const wholePlan=await prepareNativeTimberUpgrade(gw,whole.reviewed_inputs);
  const op=wholePlan.operations[0];
  assert.equal(op.timber_source.task.id,task.id);assert.equal(op.timber_source.materials.Detail_Oak,'captured-oak');
  assert.equal(op.timber_source.subtree_digest,digest('a'));assert.equal(op.timber_source.root_reference,rootOp.id);
  assert.equal(validateNativeProcedureOperation(op),true);
  assert.equal(op.parameters.member_overrides,'{}');
  assert.deepEqual(validateExistingModelEditOperations([op]).operations[0].timber_source,op.timber_source);
  await assert.rejects(SketchUpBridge.prototype.prepare_existing_model_edit.call({}, {operations:[structuredClone(op)]}), {code:'OPERATION_NOT_ALLOWED'});
  const reviewBridge = new SketchUpBridge({agentContract:{rootDir:path.join(dir,'review-tasks')},
    approval:{stateDir:path.join(dir,'review-approvals')}, executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true,auto_approve_risks:[]}});
  reviewBridge.adopt_open_model=bridge.adopt_open_model;
  reviewBridge.get_capabilities=async()=>({runtime:{compatibility:{ok:true},supported_operations:['native_procedure_attach'],
    native_procedures:{version:'native-procedures.v1',api_available:true,length_units:'mm',instance_policies:['single'],
      timber_root_upgrade:'timber-root-upgrade.v1',supported_types:[rootFamily],registered_families:[{id:rootFamily,version:1,
        parameters:{bay_lengths:{type:'string'},depth_mm:{type:'number'},column_height_mm:{type:'number'},rise_mm:{type:'number'},
          project_parameters:{type:'string'},member_overrides:{type:'string'},topology_changes:{type:'string'}}}]}}});
  const {plan:reviewed}=await reviewBridge.prepare_existing_model_edit({runtime:'queue',instruction:'Convert the selected house.',
    operations:wholePlan.operations,targets:wholePlan.targets,recursive_roots:[root.entity_path],readback_projection:'assembly-merkle.v2',
    expected_model_key:modelKey,expected_model_revision:report.model_revision,output_dir:path.join(dir,'root-review')});
  assert.deepEqual(reviewed.dsl_document.operations[0].timber_source,op.timber_source);
  assert.equal(reviewed.compile_permission,'ready_for_review',JSON.stringify(reviewed.blockers));
  reviewBridge.get_capabilities=async()=>({runtime:{compatibility:{ok:true},supported_operations:['native_procedure_attach'],
    native_procedures:{version:'native-procedures.v1',api_available:true,length_units:'mm',instance_policies:['single'],
      timber_root_upgrade:'timber-root-upgrade.v1',timber_member_upgrade:'timber-member-upgrade.v1',
      supported_types:[board.procedure_type],registered_families:[{id:board.procedure_type,version:1,parameters:{
        width_mm:{type:'number'},height_mm:{type:'number'},open_angle_deg:{type:'number'}}}]}}});
  const {plan:memberReview}=await reviewBridge.prepare_existing_model_edit({runtime:'queue',instruction:'Convert the old board door.',
    operations:boardPlan.operations,targets:boardPlan.targets,recursive_roots:[root.entity_path],readback_projection:'assembly-merkle.v2',
    expected_model_key:modelKey,expected_model_revision:report.model_revision,output_dir:path.join(dir,'member-review')});
  assert.equal(memberReview.compile_permission,'ready_for_review',JSON.stringify(memberReview.blockers));
  assert.equal(existingModelEditExecutionTargetValidationPolicy(memberReview).mode,'assembly_merkle');
  const {timber_source:unbound,...rawRoot}=op;
  assert.throws(()=>validateNativeProcedureOperation(rawRoot),/captured creation source/);
  assert.throws(()=>validateNativeProcedureOperation({...op,instance_policy:'all'}));
  assert.throws(()=>validateNativeProcedureOperation({...op,entity_path:'pid:1.2'}));
  assert.throws(()=>validateNativeProcedureOperation({...op,timber_source:{...op.timber_source,source_record_hash:'forged'}}));
  const yfSource={kind:'common_task',task:{kind:'traditional_timber',id:task.id,parameters:{chi_mm:300}},
    rule_binding:yfRuleBinding(),rendering_version:'timber-render.v2'};
  const yf=nativeUpgradeForMember(yfSource,record,record.entries[0],'@root',buildModelGraph(report));
  assert.equal(yf.operation.procedure_type,YF_NATIVE_ROOT);
  assert.equal(yf.operation.parameters.chi_mm,300);assert.equal(yf.operation.parameters.member_overrides,'[]');
  assert.equal(validateNativeProcedureOperation(yf.operation),true);
  const hallId='upgrade-diandian';
  const rootEntry={root_part_id:hallId,logical_instance_id:hallId,target:{entity_path:'pid:222'},source_definition:'root-native',
    identity_map:{[hallId]:'root', [hallId+'-frame']:'frame', [hallId+'-main-column-0--1']:'column'},
    definition_map:{['PG2_'+hallId+'-frame']:'declared-frame',['PG2_'+hallId+'-main-column-0--1']:'declared-column'}};
  const src={...yfSource,task:{kind:'traditional_timber',id:hallId,parameters:{chi_mm:300,tile_detail:'surface'}}};
  rootEntry.source=src;
  const rootNode={...buildModelGraph(report).nodes.find(n=>n.entity_path===root.entity_path),entity_path:'pid:222',reference:'root',entity_definition_name:'root-native'};
  const frameNode={...rootNode,entity_path:'pid:222.223',parent_entity_path:'pid:222',name:hallId+'-frame',reference:'frame',entity_definition_name:'declared-frame'};
  const columnNode={...rootNode,entity_path:'pid:222.223.224',parent_entity_path:frameNode.entity_path,
    name:hallId+'-main-column-0--1',reference:'column',entity_definition_name:'declared-column'};
  const modelGraph={...buildModelGraph(report),nodes:[rootNode,frameNode,columnNode]};
  const hallMembers=nativeUpgradeMembers(rootEntry,modelGraph);
  const column=hallMembers.find(m=>m.entity_path===columnNode.entity_path);
  assert.deepEqual(column.placement_path,[frameNode.name,columnNode.name]);
  const local=nativeUpgradeForMember(src,record,rootEntry,column.part_id,modelGraph);
  assert.equal(local.operation.procedure_type,'alma.timber.yf_dian.member.column');
  assert.equal(local.operation.parameters.column_diameter_mm,717.75);
  assert.equal(local.operation.entity_path,columnNode.entity_path);
  assert.equal(validateNativeProcedureOperation(local.operation),true);
  const frame=nativeUpgradeForMember(src,record,rootEntry,'frame',modelGraph);
  assert.equal(frame.operation.procedure_type,'alma.timber.yf_dian.assembly.frame');
  assert.throws(()=>nativeUpgradeForMember(src,record,rootEntry,column.part_id,{...modelGraph,
    nodes:[rootNode,frameNode,{...columnNode,reference:'foreign-column'}]}),/original member placement/);

  assert.throws(()=>nativeUpgradeForMember({...yfSource,rule_binding:{}},record,record.entries[0],'@root',buildModelGraph(report)));
  const earlier=nativeUpgradeForMember({...yfSource,rendering_version:undefined},record,record.entries[0],'@root',buildModelGraph(report));
  assert.equal(earlier.operation.timber_source.rendering_version,'timber-render.v1');
  assert.equal(earlier.operation.parameters.tile_detail,'detailed');
  const explicitLegacy=nativeUpgradeForMember({...yfSource,rendering_version:'timber-render.v1'},record,record.entries[0],'@root',buildModelGraph(report));
  assert.deepEqual(explicitLegacy.operation.parameters,earlier.operation.parameters);
  const envelope={runtime:'queue',dsl_document:{operations:wholePlan.operations},targets:wholePlan.targets,
    target_validation:{mode:'assembly_merkle',complete:true,truncated:false,projection_version:'assembly-merkle.v2',recursive_root_paths:['pid:1']}};
  assert.equal(existingModelEditExecutionTargetValidationPolicy(envelope).mode,'assembly_merkle');
  const applied={assembly_scope_baseline:{},assembly_root_placement_baseline:{'pid:1':sha256Canonical({transform:null,transformation:null,world_transform:transform,material:root.material,tag:null,visible:true})}};
  const nativeRead=structuredClone(report);
  nativeRead.recursive_index[0].native_procedure={mutable:true,procedure_type:rootFamily,parameters:structuredClone(op.parameters)};
  assert.equal(verifyAssemblyReplacementReadback(applied,nativeRead,envelope),true);
  nativeRead.recursive_index[0].material='changed-after-upgrade';
  assert.throws(()=>verifyAssemblyReplacementReadback(applied,nativeRead,envelope),{code:'MODEL_REVISION_MISMATCH'});
  nativeRead.recursive_index[0].material=root.material;
  nativeRead.recursive_index[0].native_procedure.parameters.bay_lengths='[9000]';
  assert.throws(()=>verifyAssemblyReplacementReadback(applied,nativeRead,envelope),{code:'MODEL_REVISION_MISMATCH'});

  report.model_revision=digest('b');
  await assert.rejects(prepareNativeTimberUpgrade(gw,candidate.reviewed_inputs),{code:'MODEL_REVISION_MISMATCH'});
  rows[0].geometry_summary.subtree_digest=digest('c');
  window.geometry_summary.subtree_digest=digest('c');
  const refused = (await discover()).selections[0];
  assert.equal(refused.code,'MODEL_REVISION_MISMATCH');
  assert.deepEqual(refused.details.changed_members,[{part_id:'window',entity_path:window.entity_path,status:'fingerprint_changed'}]);
  assert.equal(refused.candidates.length,0);
  window.geometry_summary.subtree_digest=digest('a');
  rows[0].geometry_summary.subtree_digest=digest('a');
  report.model_revision=digest('a');
  report.document_id='other';
  assert.equal((await discover()).selections[0].code,'SOURCE_NOT_RECORDED');
  await assert.rejects(prepareNativeTimberUpgrade(gw,candidate.reviewed_inputs),{code:'MODEL_IDENTITY_MISMATCH'});
  report.document_id='fixture-document';
  const copy=structuredClone(stored);copy.task_id='task_22222222-2222-4222-8222-222222222222';
  const clone=copy.private.creation.parameter_source;clone.creation_task_id=copy.task_id;delete clone.source_record_hash;clone.source_record_hash=sha256Canonical(clone);
  tasks.set(copy.task_id,copy);await indexCapturedParameterSource({taskStore:store,task:copy});
  assert.equal((await discover()).selections[0].code,'SOURCE_AMBIGUOUS');
  await assert.rejects(prepareNativeTimberUpgrade(gw,candidate.reviewed_inputs), {code:'MODEL_REVISION_MISMATCH'});
  selection=[];assert.equal((await discover()).selection_count,0);
  assert.equal(stored.private.creation.parameter_source.source_record_hash,record.source_record_hash);
  console.log('Selection/source discovery: current and nested occurrences, sharing, material, positions, reviewed requests, stale revisions, document changes and ambiguous sources passed.');
} finally { await fs.rm(dir,{recursive:true,force:true}); }


// A late native conversion can be consumed after its document closes. The
// original request id, operation, selected leaf, family and commit must match.
const {QueueRuntime, claimedTimberConversionWait} = await import('../src/queue-runtime.mjs');
const lateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'late-timber-'));
try {
  const queue = new QueueRuntime({queueDir:path.join(lateDir,'queue'), responseDir:path.join(lateDir,'responses')});
  queue.call = () => { throw new Error('A late receipt must never dispatch a model request'); };
  await fs.mkdir(queue.responseDir);
  await queue.withExclusiveAccess(async () => {
    const longAgo = new Date(Date.now() - 7_200_000);
    await fs.utimes(queue.lockPath, longAgo, longAgo);
    const contender = new QueueRuntime({queueDir:queue.queueDir,responseDir:queue.responseDir,staleLockMs:1000,lockTimeoutMs:1,pollIntervalMs:1});
    await assert.rejects(contender.withExclusiveAccess(() => assert.fail('A live conversion lost its lock')), {code:'QUEUE_LOCK_PRESENT'});
  });
  const now = Date.now(), requestId = '12345-' + now + '-eadc2000-036a-4e72-baaa-9c643bcdb500';
  const target = {op:'native_procedure_attach', entity_path:'pid:42.50', instance_policy:'single',
    procedure_type:'alma.timber.yf_dian.member.column', timber_source:{rule_binding:{sha256:'sha256:'+'d'.repeat(64)}}};
  const request = {id:requestId, method:'build_model',params:{code:JSON.stringify({operations:[target]}), snapshot_detail:false,
    _session_guard:{document_id:'fixture', model_revision:'sha256:'+'a'.repeat(64)}}};
  const marker = path.join(lateDir,'marker');
  await fs.writeFile(marker,JSON.stringify(request)+'\n');
  assert.equal(await claimedTimberConversionWait(request,marker,600_000),3_600_000);
  assert.equal(await claimedTimberConversionWait(request,marker,1_000),1_000);
  assert.equal(await claimedTimberConversionWait({...request,id:'different'},marker,600_000),600_000);
  const response = {result:{mutation_receipt:{version:'mutation-receipt.v1',kind:'sketchup_mutation_receipt',
    operation:'Alma Build Model',commit_state:'committed',committed_at:new Date(now+100).toISOString()},
    model_revision_complete:true,model_revision:'sha256:'+'b'.repeat(64),native_procedure_results:[{
      operation:target.op,instance_policy:'single',entity_path_before:target.entity_path,entity_path_after:'pid:42.61',
      persistent_id_before:'50',persistent_id_after:'61',affected_paths_before:['pid:42.50'],affected_paths_after:['pid:42.61'],native_procedure:{procedure_type:target.procedure_type}}]}};
  const responsePath = path.join(queue.responseDir,requestId+'.json');
  await fs.writeFile(responsePath,JSON.stringify(response));
  const options = {requestId, startedAt:new Date(now-1000).toISOString(),operation:target};
  for (const bad of [{entity_path:'pid:42.51'},{procedure_type:'alma.timber.unknown'},{instance_policy:'definition_wide'}]) {
    await assert.rejects(queue.consumeLateTimberUpgrade({...options,operation:{...target,...bad},persist:()=>assert.fail()}),{code:'ARTIFACT_INTEGRITY_ERROR'});
    await fs.access(responsePath);
  }
  await assert.rejects(queue.consumeLateTimberUpgrade({...options,persist:()=>{throw new Error('storage unavailable');}}),/storage unavailable/);
  await fs.access(responsePath);
  const rev=await queue.consumeLateTimberUpgrade({...options,persist:snapshot=>snapshot.model_revision});
  assert.equal(rev,response.result.model_revision);
  await assert.rejects(fs.access(responsePath),{code:'ENOENT'});
  console.log('Late timber commit: bound timeout extension, exact original native receipt, fail-closed recovery and durable-before-remove passed.');
} finally {await fs.rm(lateDir,{recursive:true,force:true});}
