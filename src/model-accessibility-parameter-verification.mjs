import { adoptAssemblySummary } from './model-accessibility-assembly-summary.mjs';
import { AgentContractError, sha256Canonical } from './agent-contract.mjs';
import { buildModelGraph } from './model-graph.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from './model-identity.mjs';
import { adoptParameterRoots } from './model-accessibility-scoped-readback.mjs';
import { assertDefinitionParameterSourceUnchanged } from './model-accessibility-parameter-edit.mjs';
import { compileCurrentTraditionalParameterVerification } from './traditional-timber/parameter-verification-spec.mjs';

// A scalar edit can replace a definition with newly scoped entity IDs while
// retaining the original requirements. Resolve each frozen path through the
// selected root's committed identity map, including reassigned shared copies.
export function bindCurrentVerificationPaths(creation, record, graph, views = []) {
  const paths = { ...creation.occurrence_path_map };
  const spec = creation.frozen_spec.specification;
  const required = [...(spec.required_parts || []), ...(spec.required_voids || []), ...views]
    .map(item => item.instance_path);
  for (const joint of spec.native_joint_checks || []) required.push(joint.first_instance_path, joint.second_instance_path);
  const bindings = new Map(record.entries.filter(entry => entry.identity_map && entry.target?.entity_path)
    .map(entry => [entry.logical_instance_id, entry]));
  for (const logical of required) {
    if (!Array.isArray(logical) || !logical.length) continue;
    const entry = bindings.get(logical[0]);
    if (!entry) continue;
    const root = graph.nodes.find(node => node.node_type === 'occurrence' && !node.parent_id && node.entity_path === entry.target.entity_path);
    if (!root) throw new AgentContractError('MODEL_REVISION_INCOMPLETE', 'A verification root is missing from the committed parameter source.');
    const mapped = logical.map((part, index) => index === 0 ? String(root.reference || root.persistent_id)
      : entry.identity_map[part] || creation.identity_map?.[part] || part);
    for (let depth = 1; depth <= logical.length; depth++) paths[JSON.stringify(logical.slice(0, depth))] = mapped.slice(0, depth);
  }
  return paths;
}

// A new task verifies server-owned requirements. Topology histories recompile
// every root's current trusted source; the original creation proof stays frozen.
// Neither route accepts client snapshots/specifications or reopens creation.
export async function verifyDefinitionParameterResult(gateway, task) {
  const inputs = task.inputs;
  if (Object.keys(inputs).some(key => !['creation_task_id', 'parameter_task_id', 'runtime', 'connection_task_id', 'session_contract', 'timeout_ms', 'reverify'].includes(key))) {
    throw new AgentContractError('INVALID_ARGUMENT', 'Creation-bound verification accepts only the source/parameter task ids and connection; code, snapshots, views and requirements are server-owned.');
  }
  if (!inputs.creation_task_id || !inputs.parameter_task_id) throw new AgentContractError('INVALID_ARGUMENT', 'Verification requires creation_task_id and completed parameter_task_id.');
  const source = await gateway.taskStore.getTask(inputs.creation_task_id, { includePrivate: true });
  const parameter = await gateway.taskStore.getTask(inputs.parameter_task_id, { includePrivate: true });
  const creation = source.private?.creation, record = creation?.parameter_source;
  const execution = parameter.private?.parameter_execution;
  if (source.intent !== 'create_model' || !creation?.frozen_spec || !record || parameter.intent !== 'modify_design_parameters' || parameter.state !== 'completed'
    || parameter.inputs?.parameter_edit?.creation_task_id !== source.task_id || parameter.result?.source_record_hash !== record.source_record_hash
    || parameter.result?.geometry_applied !== true || execution?.phase !== 'completed') throw new AgentContractError('INVALID_ARGUMENT', 'Verification must reference the completed parameter result for this source current version.');
  if (!parameter.private?.creation_parameter_edit?.change_plan) throw new AgentContractError('INVALID_ARGUMENT', 'Cannot verify without a completed parameter change_plan.');
  const { integrity_hmac, ...executionBody } = execution;
  if (integrity_hmac !== await gateway.taskStore.mutationReceiptLedger.sign(executionBody)) throw new AgentContractError('MUTATION_RECEIPT_INVALID', 'Parameter verification requires an intact signed execution record.');
  const edit = parameter.private.creation_parameter_edit;
  const { edit_hash, ...editBody } = edit;
  if (execution.edit_hash !== edit_hash || edit_hash !== sha256Canonical(editBody)
    || execution.parameter_source_hash_after !== record.source_record_hash) throw new AgentContractError('MUTATION_RECEIPT_INVALID', 'Current parameter requirements must match the signed completed edit and source record.');
  const runtime = creation.runtime;
  if (inputs.runtime && inputs.runtime !== runtime) throw new AgentContractError('INVALID_ARGUMENT', 'Verification cannot change the source runtime.');
  if (runtime === 'queue' && !inputs.session_contract) return gateway.taskStore.transition(task.task_id, 'awaiting_input', { reason: 'frozen_verification_connection_required', patch: {
    next_action: { action: 'connect_then_submit_verification', required: ['connection_task_id from fresh discover/connect'], task_id: task.task_id,
      tool: 'start_agent_task', arguments: { intent: 'discover', instruction: 'Connect for frozen creation verification.', inputs: { topic: 'connect', runtime: 'queue' } } } } });
  const timeoutMs = inputs.timeout_ms ?? 120000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 900000) throw new AgentContractError('INVALID_ARGUMENT', 'Verification timeout must be within 1..900000 ms.');
  const roots = parameter.private.creation_parameter_edit.change_plan.recursive_roots;
  const assembly=record.readback_projection==='assembly-merkle.v2';
  const adoption = assembly?await adoptAssemblySummary({bridge:gateway.bridge,rootPaths:roots,timeoutMs,
    recursiveLimit:parameter.private.parameter_recursive_limit||5000,expectedRevision:parameter.result.model_revision}):roots?.length > 1 ? await adoptParameterRoots({ bridge: gateway.bridge, runtime, timeoutMs,
    recursiveLimit: parameter.private.parameter_recursive_limit, rootPaths: roots })
    : await gateway.bridge.adopt_open_model({ runtime, timeoutMs, recursive: true, read_only: true,
      recursive_limit: parameter.private.parameter_recursive_limit, recursive_roots: roots });
  const graph = buildModelGraph(adoption);
  if (!graph.completeness.complete && !graph.completeness.scope_complete && !(assembly&&graph.completeness.assembly_scope_complete)) throw new AgentContractError('MODEL_REVISION_INCOMPLETE', 'Frozen verification requires complete parameter source subtrees.');
  if (modelKeyForIdentity(modelIdentityForAdoption(adoption)) !== record.model_key || graph.model_revision !== parameter.result.model_revision) throw new AgentContractError('MODEL_REVISION_MISMATCH', 'The current model is not the completed parameter edit; preserve intervening changes and reconcile first.');
  assertDefinitionParameterSourceUnchanged({ sourceRecord: record, currentModelGraph: graph });
  const currentTopology = record.entries.some(entry => entry.source?.topology_migrations?.length)
    ? compileCurrentTraditionalParameterVerification({ creation, record, graph }) : null;
  const frozenSpec = currentTopology?.frozen_spec || creation.frozen_spec;
  const views = currentTopology?.views || structuredClone(source.inputs.views || []);
  const inspected = assembly?null:await gateway.bridge.inspect_model({ runtime, timeoutMs, includeSnapshot: true });
  const snapshot = assembly?{...adoption.snapshot,model_revision:adoption.model_revision,model_revision_complete:adoption.model_revision_complete}:inspected.snapshot;
  if (!snapshot || runtime === 'queue' && (snapshot.model_revision_complete !== true || snapshot.model_revision !== graph.model_revision)) throw new AgentContractError('MODEL_REVISION_INCOMPLETE', 'Verification requires a fresh complete native snapshot of the bound revision.');
  const binding = { version: 'frozen-creation-verification.v1', creation_task_id: source.task_id, parameter_task_id: parameter.task_id,
    specification_hash: frozenSpec.hash, parameter_source_hash: record.source_record_hash, model_key: record.model_key,
    model_revision: graph.model_revision, views, edit_hash,
    ...(currentTopology ? { requirement_source: 'current_creation_bound_semantic_plans', verification_scope: currentTopology.verification_scope,
      original_creation_specification_hash: creation.frozen_spec.hash, root_bindings: currentTopology.root_bindings } : {}) };
  const signed = { ...binding, integrity_hmac: await gateway.taskStore.mutationReceiptLedger.sign(binding) };
  const sourceHash = sha256Canonical({ verification_task_id: task.task_id, model_revision: graph.model_revision });
  const previousRound = task.private?.creation?.round;
  const sameVerification = Boolean(task.private?.frozen_creation_verification)
    && sha256Canonical(task.private.frozen_creation_verification) === sha256Canonical(signed)
    && previousRound?.source_hash === sourceHash
    && previousRound?.snapshot?.model_revision === graph.model_revision;
  const privateCreation = { ...structuredClone(creation), frozen_spec: frozenSpec,
    occurrence_path_map: currentTopology?.occurrence_path_map || bindCurrentVerificationPaths(creation, record, graph, views),
    ...(currentTopology ? { per_part_failure_streak: {} } : {}), rounds: [], round: { phase: 'verification_snapshot', iteration: 0,
    source_hash: sourceHash, snapshot,
    captures: sameVerification ? structuredClone(previousRound.captures || []) : [],
    ...(sameVerification ? {
      capture_attempts: previousRound.capture_attempts || 0,
      capture_diagnostics: structuredClone(previousRound.capture_diagnostics || [])
    } : {}) } };
  task = await gateway.taskStore.update(task.task_id, { inputs: { ...inputs, runtime }, private: { ...task.private,
    creation: privateCreation, frozen_creation_verification: signed } });
  task = await gateway.taskStore.transition(task.task_id, 'verifying', { reason: 'verify_frozen_creation_after_parameter_edit' });
  task = await gateway.finalizeCreationQuality(task, assembly ? { timberSummary: adoption } : {});
  return gateway.taskStore.update(task.task_id, { result: { ...task.result, kind: 'verify_creation_result', source_creation_task_id: source.task_id,
    parameter_task_id: parameter.task_id, geometry_built: false, specification_hash: frozenSpec.hash,
    ...(currentTopology ? { verification_scope: currentTopology.verification_scope, original_creation_specification_hash: creation.frozen_spec.hash } : {}) },
    next_action: task.result.quality_accepted ? { action: 'connect_for_delivery', source_task_id: task.task_id }
      : { action: 'reverify_frozen_creation', tool: 'submit_agent_task_input', arguments: { task_id: task.task_id,
        idempotency_key: `${task.task_id}:reverify`, input: { reverify: true } }, quality_accepted: false, remaining: task.result.quality.remaining } });
}
