import path from 'node:path';
import { AgentContractError, sha256Canonical } from '../agent-contract.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from '../model-identity.mjs';
import { buildModelGraph } from '../model-graph.mjs';
import { adoptAssemblySummary } from '../model-accessibility-assembly-summary.mjs';
import { parameterSourceDocumentBinding, parameterSourcesForSelectedRoots } from '../model-accessibility-parameter-discovery.mjs';
import { readVerifiedModelAccessibilitySavedReceipt } from '../model-accessibility-delivery.mjs';
import { assertDefinitionParameterSourceUnchanged, assertSavedParameterSourceRecord, changedTimberSourceMembers } from '../model-accessibility-parameter-edit.mjs';
import { assertTraditionalAssemblyRuleBinding, normalizeTraditionalAssembly, TRADITIONAL_RENDER_VERSION } from './assembly-plan.mjs';
import { genericRootUpgrade, yfRootUpgrade } from './native-root-upgrades.mjs';
import { buildTraditionalAssemblyRecipe } from './assembly-compiler.mjs';

const fail = (code, message, details) => { throw new AgentContractError(code,message,{details}); };

// Source-owned converters for the generic assembly and YF recipe can handle
// @root or a captured member id. A null result leaves the member to the
// existing converters. These callbacks are never supplied through MCP inputs.
const nativeTimberPlanners = new Map();
export function registerNativeTimberUpgradePlanner(sourceKind, planner) {
  if (!['traditional_assembly', 'traditional_timber'].includes(sourceKind) || typeof planner !== 'function')
    throw new TypeError('Expected a source kind and conversion planner.');
  const handlers = nativeTimberPlanners.get(sourceKind) || [];
  if (handlers.includes(planner)) throw new TypeError('The conversion planner is already registered.');
  nativeTimberPlanners.set(sourceKind,[...handlers,planner]);
}
registerNativeTimberUpgradePlanner('traditional_assembly',genericRootUpgrade);
registerNativeTimberUpgradePlanner('traditional_timber',yfRootUpgrade);

// Restrict conversion to the exact semantic member in the captured source.
// All placement (including the parent's transform) stays on the selected occurrence.
export function nativeUpgradeForMember(source, record, entry, partId, graph) {
  const handlers = source.kind === 'common_task' ? nativeTimberPlanners.get(source.task?.kind) : [];
  for (const planner of handlers || []) {
    const planned = planner({source, record, entry, partId, graph});
    if (planned) return planned;
  }
  if (partId === '@root') fail('CAPABILITY_UNSUPPORTED','No whole-root conversion is registered for this source.',{source_kind:source.task?.kind});
  if(source.kind !== 'common_task' || source.task?.kind !== 'traditional_assembly')
    fail('CAPABILITY_UNSUPPORTED','This source has no registered native conversion for its complete assembly.',{part_id:partId,source_kind:source.task?.kind});
  assertTraditionalAssemblyRuleBinding(source.rule_binding);
  if(source.rendering_version !== TRADITIONAL_RENDER_VERSION)fail('MODEL_REVISION_MISMATCH','The original rendering rule is unavailable.',{part_id:partId});
  const task=source.task;
  const normalized=normalizeTraditionalAssembly(task.assembly,task.parameters);
  const member=normalized.plan.assemblies.find(a=>a.id===partId);
  if(!member)fail('INVALID_ARGUMENT','Selected part_id is absent from the trusted source.',{part_id:partId});
  if(member.family!=='joinery_panel' || (member.parameters.type??'lattice')!=='lattice')
    fail('CAPABILITY_UNSUPPORTED','No native conversion is registered for this member.',{part_id:partId,family:member.family});
  const original=buildTraditionalAssemblyRecipe({id:task.id,assembly:task.assembly,parameters:task.parameters});
  const resolved=original.family_parameter_sources[partId];
  const parameters={width_mm:resolved.width_mm.value,height_mm:resolved.height_mm.value,bars:member.parameters.bars??6,
    frame_width_mm:member.parameters.frame_width_mm??55,panel_depth_mm:member.parameters.thickness_mm??70,
    base_mm:member.parameters.base_mm??800,material_name:record.material_map.Detail_Oak};
  if(typeof parameters.material_name!=='string'||!parameters.material_name)
    fail('MODEL_REVISION_MISMATCH','Original material binding is unavailable for this window.',{part_id:partId});
  if(parameters.width_mm<300||parameters.width_mm>4000||parameters.height_mm<300||parameters.height_mm>4000||
      (parameters.width_mm-2*parameters.frame_width_mm)/(parameters.bars+1)<=24)
    fail('CAPABILITY_UNSUPPORTED','The source window is outside the native family dimensions.',{part_id:partId,parameters});
  const logical=task.id+'-'+partId;
  const actualId=entry.identity_map?.[logical], definition=entry.definition_map?.['PG2_'+logical];
  const matches=graph.nodes.filter(n=>n.node_type==='occurrence'&&n.parent_entity_path===entry.target.entity_path&&
    n.entity_type==='component_instance'&&n.reference===actualId&&n.entity_definition_name===definition);
  if(!actualId||!definition||matches.length!==1)
    fail('MODEL_REVISION_MISMATCH','The original member binding no longer identifies exactly one component.',{part_id:partId});
  const target=matches[0];
  const parameterSources=Object.entries(parameters).map(([parameter,value])=>{
    if(parameter==='material_name')return {parameter,value,source:'existing_material',source_key:'Detail_Oak'};
    const sourceKey=parameter==='panel_depth_mm'?'thickness_mm':parameter;
    const provenance=resolved[sourceKey];
    return {parameter,value,unit:parameter==='bars'?'count':'mm',
      source:provenance?.source_parameter?'bound_parameter':provenance?.basis==='derived'?'derived_dimension':
        Object.hasOwn(member.parameters,sourceKey)?'assembly_parameter':'render_rule_default',
      source_key:provenance?.source_parameter??sourceKey};
  });
  return {
    operation:{op:'native_procedure_attach',entity_path:target.entity_path,instance_policy:'single',
      procedure_type:'alma.timber.lattice_window',parameters},
    member:{part_id:partId,logical_id:logical,entity_path:target.entity_path,
      previous_definition:definition,rule_binding:source.rule_binding,
      conversion:{source_family:member.family,source_type:member.parameters.type??'lattice',
        native_family:'alma.timber.lattice_window',native_version:1,instance_policy:'single',
        input_geometry:'retained_by_procedure',generated_output:'frame_and_lattice_bars',
        parameter_sources:parameterSources}}
  };
}

export function timberUpgradeTimeout(inputs) {
  // An individual member can be inside a full-scale signed hall. Every
  // conversion validates the complete document. Faster files return sooner.
  const value = inputs.timeout_ms ?? 600_000;
  if (!Number.isInteger(value) || value < 1 || value > 600000) fail('INVALID_ARGUMENT', 'Invalid timeout_ms.');
  return value;
}

// The full native revision remains the write precondition. Only a genuine
// saved delivery can establish equivalence across two host representations.
export function assertSavedTimberUpgradeSource({record, receipt, graph, modelKey, adoption, targetMajor, historicalSnapshot}) {
  assertSavedParameterSourceRecord({sourceRecord:record,currentModelGraph:graph,modelKey,savedReceipt:receipt});
  const file = adoption.model_identity?.source_path || adoption.model_info?.source_path;
  if (!file || path.resolve(file) !== receipt.file_path) fail('MODEL_IDENTITY_MISMATCH','The active model is not the verified saved delivery.');
  const compareSubtrees=()=>assertDefinitionParameterSourceUnchanged({sourceRecord:record,currentModelGraph:graph});
  if (graph.model_revision === receipt.post_save_revision) return compareSubtrees();
  const fileGuid=receipt.after_identity?.model_guid;
  const sameSavedGuid = typeof fileGuid === 'string' && fileGuid.trim().length > 0 && adoption.model_identity?.model_guid === fileGuid;
  const clean = adoption.model_modified === false && adoption.model_revision_complete === true &&
    adoption.model_revision === graph.model_revision;
  // A digest without the desktop resource block is an exact match only if all
  // remaining geometry and document state serialize identically across hosts.
  const equivalentRevision = adoption.pre_desktop_revision === receipt.post_save_revision;
  // Different SDKs can also enumerate different rendering options. For files
  // positively signed as saved by 2026, the saved full-document GUID + clean
  // native state + the exact signed bytes identify the original document.
  const sourceVersion=receipt.saved_by_sketchup || receipt.saved_file_format;
  const confirmedWriter = /^26\.\d+(?:\.\d+)*$/.test(sourceVersion || '') &&
    (!receipt.saved_file_format || receipt.saved_file_format.startsWith('26.'));
  const sourceGeometryMatches = !receipt.saved_geometry_digest || receipt.saved_geometry_digest === adoption.model_geometry_digest;
  const diskGuidMatches = sameSavedGuid && adoption.saved_file_guid === fileGuid;
  const verifiedFileIdentity = confirmedWriter && diskGuidMatches;
  if (targetMajor !== 27 || !clean || !sameSavedGuid || !sourceGeometryMatches ||
      (adoption.saved_file_guid != null && !diskGuidMatches) ||
      !confirmedWriter || !(equivalentRevision || verifiedFileIdentity)) {
    // Report the measured difference only for the same source file. In an
    // older signed record only the root fingerprint may have been retained.
    const differences = diskGuidMatches ? record.entries.flatMap(entry => changedTimberSourceMembers(entry, graph)) : [];
    fail('MODEL_REVISION_MISMATCH','The active 2027 document does not match the complete signed 2026 delivery.',
      {clean, same_saved_guid:sameSavedGuid, matching_legacy_revision:equivalentRevision, confirmed_2026_writer:confirmedWriter,
        matching_file_guid:diskGuidMatches, matching_geometry:sourceGeometryMatches, ...(differences.length ? {changed_members:differences} : {})});
  }
  // Before independent geometry digests, a released writer could certify the
  // *entire* final rule-generated revision in every root baseline. A fresh
  // clean document opened from those exact signed bytes and with both native
  // GUIDs matching is that same baseline, even if a newer SDK round-trips
  // per-face geometry differently. Scenes captured at differing revisions and
  // current writers still require their original per-root fingerprints.
  const signedFinalRuleState = !receipt.saved_by_sketchup && !receipt.saved_geometry_digest &&
    receipt.parameter_binding?.creation_task_id===record.creation_task_id &&
    receipt.parameter_binding_evidence === 'signed_save_intent_and_receipt' &&
    receipt.saved_file_format?.startsWith('26.') && diskGuidMatches &&
    historicalSnapshot?.model_revision===receipt.post_save_revision && historicalSnapshot.model_revision_complete===true &&
    ['model_revision_total_seen','model_revision_unique_entities','model_revision_reachable_definitions'].every(key=>
      Number.isSafeInteger(adoption[key]) && adoption[key]>0 && adoption[key]===historicalSnapshot[key]) &&
    record.entries.every(entry=>{
      if (entry.design_graph?.model_revision!==receipt.post_save_revision ||
          entry.source?.kind!=='common_task' || !['traditional_timber','traditional_assembly'].includes(entry.source?.task?.kind)) return false;
      const occurrences=graph.nodes.filter(node=>node.node_type==='occurrence' && node.entity_path===entry.target.entity_path);
      const root=occurrences[0];
      const earlier=historicalSnapshot.instances.filter(instance=>String(instance.persistent_id)===entry.target.entity_path.slice(4));
      return occurrences.length===1 && root.entity_type==='component_instance' && !root.parent_entity_path &&
        root.entity_definition_name===entry.source_definition && root.reference===entry.identity_map?.[entry.logical_instance_id] &&
        earlier.length===1 && earlier[0].id===root.reference && earlier[0].definition===root.entity_definition_name &&
        earlier[0].bounding_box && root.bounding_box && sha256Canonical(earlier[0].bounding_box)===sha256Canonical(root.bounding_box);
    });
  if (!signedFinalRuleState) compareSubtrees();
}

// An early single-building receipt identifies its final rule verification. Its
// original host snapshot provides independent topology counts and root bounds.
async function historicalRuleSnapshot(store,receipt,record) {
  if (receipt.saved_by_sketchup || receipt.saved_geometry_digest || !receipt.saved_file_format?.startsWith('26.') ||
      receipt.parameter_binding?.creation_task_id!==record.creation_task_id ||
      receipt.parameter_binding_evidence!=='signed_save_intent_and_receipt' ||
      record.entries.some(entry=>entry.design_graph?.model_revision!==receipt.post_save_revision)) return null;
  const source=await store.getTask(receipt.source_task_id,{includePrivate:true});
  const verification=source.private?.frozen_creation_verification;
  if (source.intent!=='verify_model' || source.state!=='completed' || source.result?.kind!=='verify_creation_result' ||
      !verification || verification.creation_task_id!==record.creation_task_id ||
      verification.parameter_source_hash!==record.source_record_hash || verification.model_revision!==receipt.post_save_revision ||
      verification.specification_hash!==receipt.source_binding?.frozen_specification_hash) return null;
  const {integrity_hmac,...body}=verification;
  if (integrity_hmac!==await store.mutationReceiptLedger.sign(body)) fail('ARTIFACT_INTEGRITY_ERROR','Historical native rule verification signature differs.');
  const snapshot=source.result.snapshot;
  return Array.isArray(snapshot?.instances) ? snapshot : null;
}

export async function verifiedUpgradeGeometry(gateway, { record, entry, receipt, documentBinding }, timeoutMs, expectedRevision, hostCapabilities, focusPaths=[]) {
  const rootPaths = receipt ? record.entries.map(item => item.target.entity_path) : [entry.target.entity_path];
  const adoption = await adoptAssemblySummary({bridge:gateway.bridge, rootPaths, expectedRevision, focusPaths, freshScopedRead:true,
    recursiveLimit:Math.min(5000, gateway.bridge.executionPolicy.resource_limits.max_recursive_entities), timeoutMs});
  const graph = buildModelGraph(adoption), modelKey = modelKeyForIdentity(modelIdentityForAdoption(adoption));
  const document = parameterSourceDocumentBinding(adoption);
  if (receipt) {
    const targetMajor = adoption.sketchup_api_major ?? Number.parseInt(hostCapabilities?.plugin?.sketchup_version,10);
    const historicalSnapshot=await historicalRuleSnapshot(gateway.taskStore,receipt,record);
    assertSavedTimberUpgradeSource({record,receipt,graph,modelKey,adoption,targetMajor,historicalSnapshot});
  } else {
    if (documentBinding !== document || modelKey !== record.model_key) fail('MODEL_IDENTITY_MISMATCH', 'The selected document differs from the original source binding.');
    assertDefinitionParameterSourceUnchanged({sourceRecord:record,currentModelGraph:graph,selectedRootPath:entry.target.entity_path});
  }
  return {graph, modelKey, document, adoption};
}

export function explicitMemberProposal(source, partId, context, caps) {
  const {record, entry, receipt} = source;
  const {graph, modelKey, document, adoption} = context;
  const {operation, member} = nativeUpgradeForMember(entry.source, record, entry, partId, graph);
  const conversion = member.conversion;
  if (operation.timber_source?.member && caps?.native_procedures?.timber_member_upgrade!=='timber-member-upgrade.v1') {
    fail('CAPABILITY_UNSUPPORTED','This host does not report validated timber member conversion.',{part_id:partId});
  }
  if (operation.timber_source && caps?.native_procedures?.timber_root_upgrade !== 'timber-root-upgrade.v1') {
    fail('CAPABILITY_UNSUPPORTED','This host does not report validated whole-root timber conversion.');
  }
  const installed = new Set(caps?.native_procedures?.registered_families?.filter(f=>f.version===conversion.native_version).map(f=>f.id));
  if (!(conversion.required_families || [operation.procedure_type]).every(id=>installed.has(id))) {
    fail('CAPABILITY_UNSUPPORTED','The active host lacks the registered procedure version for this member.',{part_id:partId, procedure_type:operation.procedure_type});
  }
  if (operation.timber_source?.member?.slot) {
    const schema=caps.native_procedures.registered_families.find(f=>f.id===operation.procedure_type).parameters || {};
    conversion.parameter_sources=conversion.parameter_sources.filter(row=>Object.hasOwn(schema,row.parameter)).map(row=>{
      const spec=schema[row.parameter];
      const value=Array.isArray(row.value)?JSON.stringify(row.value):row.value;
      operation.parameters[row.parameter]=value;
      return {...row,value,...(spec.unit?{unit:spec.unit}:{})};
    });
  }
  const node = graph.nodes.find(n=>n.node_type==='occurrence' && n.entity_path===operation.entity_path);
  const native = adoption.recursive_index.find(item=>item.entity_path===operation.entity_path);
  if (!node || !native || !Object.hasOwn(native,'native_procedure') || native.native_procedure !== null) {
    fail('OPERATION_NOT_ALLOWED','Conversion requires a regular component with observed native procedure metadata.',{part_id:partId});
  }
  if (node.effective_locked || node.locked) fail('OPERATION_NOT_ALLOWED','The member or a containing instance is locked.',{part_id:partId});
  const peers = graph.nodes.filter(item => item.node_type === 'occurrence' && item.entity_type === 'component_instance' &&
    node.entity_definition_persistent_id && item.entity_definition_persistent_id === node.entity_definition_persistent_id);
  const occurrence = {entity_path:node.entity_path, world_transform:node.world_transform, world_origin_mm:native.world_origin_mm ?? null, assigned_material:node.material,
    observed_peer_paths:peers.filter(item=>item.entity_path!==node.entity_path).slice(0,16).map(item=>item.entity_path),
    peer_paths_complete:peers.length===node.entity_definition_occurrence_count && peers.length<=17,
    definition_occurrences:node.entity_definition_occurrence_count ?? null, parent_definition_occurrences:node.affected_instance_count,
    shared_definition:node.shared_definition || (node.entity_definition_occurrence_count ?? 0)>1, instance_policy:'single'};
  const binding = {model_revision:graph.model_revision, model_key:modelKey, creation_task_id:record.creation_task_id,
    root_path:entry.target.entity_path, source_record_hash:record.source_record_hash, member:{...member, occurrence}};
  const preview = {entity_path:node.entity_path, document_binding:document, model_revision:graph.model_revision,
    source_record_hash:record.source_record_hash};
  const request = {creation_task_id:record.creation_task_id, root_path:entry.target.entity_path, part_id:partId,
    ...(receipt ? {saved_delivery_task_id:receipt.delivery_task_id} : {}), expected:preview};
  return {operations:[operation], targets:[{entity_path:operation.entity_path,edit_scope:'instance_path',instance_policy:'make_unique'}],
    binding, reviewed_inputs:{runtime:'queue',timber_upgrade:request}};
}

export async function prepareNativeTimberUpgrade(gateway,inputs) {
  const req=inputs.timber_upgrade;
  const allowed=['creation_task_id','part_id','root_path','saved_delivery_task_id','expected'];
  if(inputs.runtime!=='queue' || !req || typeof req!=='object' || Array.isArray(req) ||
    Object.keys(req).some(key=>!allowed.includes(key)) || !/^task_[0-9a-f-]+$/.test(req.creation_task_id) ||
    !/^pid:[1-9]\d*$/.test(req.root_path) || typeof req.part_id!=='string'||!req.part_id.length ||
    (Object.hasOwn(req,'saved_delivery_task_id') && !/^task_[0-9a-f-]+$/.test(req.saved_delivery_task_id)) ||
    (Object.hasOwn(req,'expected') && (!req.expected || typeof req.expected!=='object' || Array.isArray(req.expected))))
    fail('INVALID_ARGUMENT','Use an explicit source-bound member from the selection preview or supply its creation_task_id, root_path and part_id.');
  const sourceTask=await gateway.taskStore.getTask(req.creation_task_id,{includePrivate:true});
  const creation=sourceTask.private?.creation,record=creation?.parameter_source;
  if(sourceTask.intent!=='create_model' || creation?.parameter_edit_support?.baseline_captured!==true || record?.creation_task_id!==req.creation_task_id || record.runtime!=='queue')
    fail('OPERATION_NOT_ALLOWED','Selected object has no trusted queue creation baseline.',{part_id:req.part_id});
  const entry=record.entries.find(e=>e.target.entity_path===req.root_path);
  if(!entry)fail('INVALID_ARGUMENT','Selected root does not belong to the original task.',{root_path:req.root_path,part_id:req.part_id});
  const timeoutMs=timberUpgradeTimeout(inputs);
  const caps=(await gateway.bridge.get_capabilities({runtime:'queue',timeoutMs})).runtime;
  const receipt=req.saved_delivery_task_id ? await readVerifiedModelAccessibilitySavedReceipt({taskStore:gateway.taskStore,deliveryTaskId:req.saved_delivery_task_id}) : null;
  const source={record,entry,receipt,documentBinding:creation.parameter_source_document_binding};
  const context=await verifiedUpgradeGeometry(gateway,source,timeoutMs,req.expected?.model_revision,caps,
    req.expected?.entity_path?.includes('.')?[req.expected.entity_path]:[]);
  const claims = (await parameterSourcesForSelectedRoots(gateway.taskStore,context.adoption,[req.root_path])).get(req.root_path);
  if (claims.length > 1 || (claims.length === 1 && claims[0].record.creation_task_id !== req.creation_task_id) ||
      (req.expected && !claims.length)) {
    fail('MODEL_REVISION_MISMATCH','The selected occurrence no longer has the unique creation source shown in the preview.');
  }
  const proposal=explicitMemberProposal(source,req.part_id,context,caps);
  if (req.expected && sha256Canonical(req.expected)!==sha256Canonical(proposal.reviewed_inputs.timber_upgrade.expected))
    fail('MODEL_REVISION_MISMATCH','The document, selected occurrence, source or model revision changed after the conversion preview.');
  return proposal;
}
