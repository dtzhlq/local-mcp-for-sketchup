import { AgentContractError, normalizeAgentError, sha256Canonical } from './agent-contract.mjs';
import { randomUUID } from 'node:crypto';
import { evaluateParameterDesign, isParameterDesignInputError, parameterDesignInputError, parameterDesignControlContract, parameterCreationCapability, parameterSelectionResult } from './parameter-design.mjs';
import { modelIdentityForAdoption, modelKeyForIdentity } from './model-identity.mjs';
import { nativeProcedureMatchesReviewedParameters } from './existing-model-editing.mjs';

const copy = value => structuredClone(value);
const fail = (code, message) => { throw new AgentContractError(code, message); };
const timeout = task => task.inputs.timeout_ms || 30_000;
const sourceHash = inputs => sha256Canonical({ code: inputs.code, parameter_design: inputs.parameter_design,
  runtime: inputs.runtime, modeling_mode: inputs.modeling_mode, detail_spec: inputs.detail_spec || null,
  spec: inputs.spec || null, views: inputs.views || null });

// Preflight and creation validate the same document without creating child
// tasks. Bind correction guidance to this capability read, never to client data.
export function evaluateParameterInput(inputs, runtime, capabilities) {
  let document;
  try {
    if (inputs.code) {
      try { document = JSON.parse(inputs.code); } catch {
        if (inputs.modeling_mode === 'native_parametric') throw parameterDesignInputError('Provide valid JSON DSL in inputs.code; it must define the new root and its input geometry.', '/inputs/code', 'valid JSON DSL string');
        fail('INVALID_ARGUMENT', 'Creation requires JSON DSL.');
      }
    }
    return {selection:evaluateParameterDesign({ inputs, runtime, capabilities, document }), document};
  } catch (error) {
    if (isParameterDesignInputError(error)) {
      const route = parameterCreationCapability({inputs,runtime,capabilities});
      const requested = inputs.parameter_design?.procedure_type;
      error.controlContract = parameterDesignControlContract(route.supported_procedures.includes(requested) ? requested : route.supported_procedures);
    }
    throw error;
  }
}

export async function prepareParameterCreation(gateway, task) {
  if (task.private?.creation) return { task, handled: false };
  if (task.private?.parameter_creation) return { task: await continueParameterCreation(gateway, task), handled: true };
  const runtime = task.inputs.runtime || 'mock';
  if (runtime === 'queue' && !task.inputs.session_contract) fail('HANDSHAKE_REQUIRED', 'Connect to the intended SketchUp document before choosing its modeling mode or generating geometry.');
  const capabilities = (await gateway.bridge.get_capabilities({ runtime, timeoutMs: timeout(task) })).runtime;
  const {selection} = evaluateParameterInput(task.inputs, runtime, capabilities);
  const preflight = task.private?.parameter_design_preflight;
  if (preflight?.status === 'validating') {
    await assertPreflightProof(gateway, task, preflight);
    task = await gateway.taskStore.update(task.task_id, {private:{...task.private, parameter_design_preflight:await sealPreflight(gateway,{...preflight,status:'accepted'})}});
  }
  task = await gateway.taskStore.update(task.task_id, { private: { ...task.private, modeling_selection: selection } });
  if (selection.requires_choice) {
    return { handled: true, task: await gateway.taskStore.transition(task.task_id, 'awaiting_input', {
      reason: 'modeling_mode_required_before_generation', patch: {
        result: parameterSelectionResult(selection),
        next_action: { action: 'submit_task_input', required: ['modeling_mode'], choices: selection.choices,
          ...(selection.supported_procedures.length ? { native_requires: ['parameter_design','code'] } : {reason: selection.reason}) }
      }
    }) };
  }
  if (selection.mode !== 'native_parametric') return { task, handled: false };
  // Native orchestration is intentionally one immutable source and one newly
  // created root. Child tasks retain the existing creation and reviewed-edit
  // authorization, atomic transactions and durable receipt recovery.
  if (!task.inputs.code || task.inputs.refinement_code || task.inputs.scene_plan || task.inputs.source_image_model) {
    fail('INVALID_ARGUMENT', 'Native parameter creation requires one initial JSON DSL input document.');
  }
  task = await gateway.taskStore.update(task.task_id, { private: { ...task.private, parameter_creation: {
    version: 'parameter-creation.v1', source_hash: sourceHash(task.inputs), design: copy(selection.design),
    operation_id: task.private?.parameter_design_preflight?.operation_id || parameterOperationId(task, sourceHash(task.inputs), 0),
    design_revision: task.private?.parameter_design_preflight?.revision || 0,
    host: copy(selection.host), creation_task_id: null, review_task_id: null
  } } });
  return { handled: true, task: await continueParameterCreation(gateway, task, { input: task.inputs }) };
}

export function validateParameterCreationSubmission(task, input) {
  if (!task.private?.parameter_creation && !['accepted','validating'].includes(task.private?.parameter_design_preflight?.status)) return;
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['session_contract', 'connection_task_id', 'runtime', 'note'].includes(key))
    || input.runtime !== undefined && input.runtime !== (task.inputs.runtime || 'mock')) {
    fail('INVALID_ARGUMENT', 'The parameter design and input geometry are frozen. Submit only the same-runtime connection and optional review note.');
  }
}

async function persist(gateway, task, record) {
  task = await gateway.taskStore.getTask(task.task_id, { includePrivate: true });
  return gateway.taskStore.update(task.task_id, { private: { ...task.private, parameter_creation: copy(record) } });
}

// Attachment is always save_model:false. A path, an older delivery or a
// successful procedure readback cannot establish a save of this revision.
export function parameterDeliveryCard(record, native, completion, evidence, guard = native?.output_edit_guard) {
  const design = record.design;
  const card = {
    completion, evidence_level: evidence,
    design_intent: { verification: 'declared_only', invariants: design.invariants },
    persistence: { state: native ? 'memory_only' : 'save_unverified', saved_by_task: false,
      action: 'After checking the result, use SketchUp File > Save As to save a separate SKP.' }
  };
  if (guard) card.output_protection = {status: guard.status,
    guidance: guard.regeneration_allowed === true ? 'Edited output blocks Agent regeneration.'
      : 'Output protected. Read-only inspection and native editing remain available. Do not regenerate.'};
  if (!native) return card;
  const editing = {
    follow_me: {
      edit_location: 'Edit the component source path or profiles. Exit to regenerate.',
      linked_changes: 'Sweep updates on all instances sharing the definition.',
      fixed: 'For length, keep the anchored end, profiles and placement fixed.'
    },
    copy_along: {
      edit_location: 'Select component > Entity Info > Copy Along (count, distance or gap).',
      linked_changes: 'Copies redistribute for all instances sharing the definition.',
      fixed: 'Distribution preserves the source and guide.'
    },
    solid_tools: {
      edit_location: 'Open Solid Tools controls on the component or edit its input operands.',
      linked_changes: 'The Boolean result updates for instances sharing the definition.',
      fixed: 'Changing Boolean options preserves input operands.'
    }
  }[design.procedure_type];
  return {...card, root_path:record.binding.root_path, target_id:design.target_id, editable_controls:design.editable_parameters, ...editing};
}

async function parentResult(gateway, task, record, child, { native = null, error = null, guard } = {}) {
  const done = Boolean(native);
  const childUnknown = child?.last_error?.details?.outcome_unknown === true || child?.last_error?.details?.queue_request?.observed_response === false || (['executing','verifying'].includes(child?.state) && !child?.result?.mutation_receipt) || child?.private?.creation?.round?.phase === 'executing';
  const inputUnknown = !record.input_revision && childUnknown;
  const isReview = child?.task_id === record.review_task_id && Boolean(record.review_task_id);
  // A committed child is durable evidence of a write, even when the separate
  // read-only inventory on the parent is truncated, stale or interrupted.
  const committed = isReview && (child.state === 'completed' || Boolean(child.private?.mutation_finalization?.receipt_id));
  const nativeUnknown = !done && isReview && (committed || childUnknown);
  const unknown = inputUnknown || nativeUnknown;
  // A response projection failure can occur after the input child has
  // persisted its snapshot, before the parent has copied its revision.
  const inputSnapshot = child?.task_id === record.creation_task_id && child?.private?.creation?.round?.snapshot;
  const created = record.geometry_created === true || record.input_revision || inputSnapshot ? true : inputUnknown ? null : false;
  const qualityPending = created && child?.task_id === record.creation_task_id && child.state !== 'completed';
  const stage = done ? 'native_completed' : nativeUnknown ? 'native_outcome_unknown' : inputUnknown ? 'inputs_outcome_unknown'
    : qualityPending ? 'inputs_created_quality_pending' : created ? 'inputs_created_native_pending' : 'inputs_pending';
  const nativeStatus = done ? 'verified' : committed ? 'committed_unverified' : nativeUnknown ? 'outcome_unknown' : 'not_written';
  const evidence = done ? 'native_readback' : committed ? 'attachment_receipt' : created ? 'input_geometry_only' : 'design_only';
  const delivery = parameterDeliveryCard(record, native, nativeStatus, evidence, guard);
  let next = null;
  if (unknown) {
    next = { action: 'resume_agent_task', tool: 'resume_agent_task', arguments: { task_id: task.task_id },
      reason: committed ? 'Attachment committed. Check the original document read-only. Do not repeat creation or attachment.'
        : 'Check the existing task receipt only. Do not replay an uncertain write.' };
  } else if (qualityPending && child.state === 'awaiting_input') {
    next = { action: 'reverify_parameter_inputs', tool: 'submit_agent_task_input', task_id: child.task_id,
      parent_task_id: task.task_id, required: ['new idempotency_key', 'input.reverify=true'],
      reason: 'Recheck the input child without rebuilding. If QA still fails, review it manually. Resume the parent only after QA passes at the original revision.' };
  } else if (!done) {
    next = {
      action: 'continue_parameter_creation',
      ...(child?.next_action || {}), task_id: task.task_id, parent_task_id: task.task_id,
      ...(record.review_task_id ? { review_task_id: record.review_task_id } : { creation_task_id: record.creation_task_id }),
      submit_task_id: task.task_id, required: ['fresh connection_task_id or session_contract', 'stable submit idempotency_key']
    };
  }
  return gateway.taskStore.transition(task.task_id, done ? 'completed' : 'awaiting_input', {
    reason: done ? 'native_parameter_creation_verified' : 'parameter_creation_child_pending', patch: {
      last_error: error || child?.last_error || null,
      result: { kind: 'parameter_creation_result', stage, native_status: nativeStatus, host: record.host, modeling_mode: 'native_parametric',
        geometry_created: created, outcome_unknown: unknown, native_generated: done ? true : nativeUnknown ? null : false, creation_task_id: record.creation_task_id,
        review_task_id: record.review_task_id, parameter_design: record.design, delivery_card: delivery, evidence_level: evidence,
        affected_scope: record.binding ? { root_path: record.binding.root_path, instance_policy: 'single' } : null,
        ...(native ? { actual_controls: native.parameters || {}, native_procedure: native, native_editing: {
          control_kind: record.design.procedure_type === 'follow_me' ? 'control_geometry' : 'native_parameters',
          editable_controls: record.design.procedure_type === 'follow_me' ? ['path','profiles'] : Object.keys(native.parameters || {}),
          edit_location: delivery.edit_location },
          model_revision: child.result.model_revision_after } : {}),
        ...(child?.result?.approval_challenge ? { approval_challenge: child.result.approval_challenge } : {}),
        ...(error || child?.last_error ? { blocker: error || child.last_error } : {}) },
      next_action: next
    }
  });
}

export async function continueParameterCreation(gateway, task, { input = {}, submit = false, idempotencyKey } = {}) {
  let record = copy(task.private.parameter_creation);
  if (record.source_hash !== sourceHash(task.inputs)) fail('PLAN_HASH_MISMATCH', 'The frozen parameter creation source changed.');
  if (task.state === 'completed') return task;
  // Never turn a fresh connection into permission to resend an uncertain write.
  const reconcileOnly = task.result?.outcome_unknown === true;
  if (task.state === 'awaiting_input') task = await gateway.taskStore.transition(task.task_id, 'understanding', { reason: 'continue_parameter_creation' });
  if (task.state !== 'understanding') fail('TASK_STATE_CONFLICT', 'Parameter creation cannot continue from this state.');
  if (!record.creation_task_id) {
    const inputs = { runtime: 'queue', modeling_mode: 'static_geometry', code: task.inputs.code };
    for (const key of ['detail_spec', 'spec', 'views', 'include_preview', 'timeout_ms']) if (Object.hasOwn(task.inputs, key)) inputs[key] = copy(task.inputs[key]);
    const started = await gateway.start({ intent: 'create_model', instruction: 'Create only the reviewed parameter design input geometry, preserving existing objects.',
      idempotency_key: record.operation_id ? `${task.task_id}:${record.operation_id}:inputs:v1` : `${task.task_id}:parameter-inputs:v1`, inputs });
    record.creation_task_id = started.task_id;
    task = await persist(gateway, task, record);
  }
  let creation = await gateway.taskStore.getTask(record.creation_task_id, { includePrivate: true });
  if (!creation.private?.creation?.round?.snapshot) {
    const pending = ['understanding', 'executing', 'verifying'].includes(creation.state);
    if (pending) {
      await gateway.resume({ task_id: creation.task_id });
      creation = await gateway.taskStore.getTask(record.creation_task_id, { includePrivate: true });
    }
    if (!reconcileOnly && creation.state === 'awaiting_input' && input.session_contract) {
      await gateway.submit({ task_id: creation.task_id,
        idempotency_key: record.operation_id ? `${task.task_id}:${record.operation_id}:input-connection:${sha256Canonical(input.session_contract)}` : `${task.task_id}:parameter-input-connection:${sha256Canonical(input.session_contract)}`,
        input: { session_contract: input.session_contract } });
    }
    creation = await gateway.taskStore.getTask(record.creation_task_id, { includePrivate: true });
    if (!creation.private?.creation?.round?.snapshot) return parentResult(gateway, task, record, creation);
  }
  if (!record.input_revision) {
    const snapshot = creation.private.creation.round.snapshot;
    if (!snapshot.model_revision || snapshot.model_revision_complete !== true) {
      record.geometry_created = true; task = await persist(gateway, task, record);
      fail('MODEL_REVISION_INCOMPLETE', 'Input creation did not return a complete native revision; attachment is blocked.');
    }
    record.input_revision = snapshot.model_revision;
    record.geometry_created = true; task = await persist(gateway, task, record);
  }
  if (creation.state !== 'completed') return parentResult(gateway, task, record, creation);
  if (!record.review_task_id) {
    const started = await gateway.start({ intent: 'reviewed_existing_model_edit',
      instruction: 'Prepare the declared control inputs and attach the selected native procedure only to this creation task’s new root.',
      idempotency_key: record.operation_id ? `${task.task_id}:${record.operation_id}:attach:v1` : `${task.task_id}:parameter-attach:v1`,
      inputs: { runtime: 'queue', parameter_creation_task_id: task.task_id, ...(record.operation_id?{parameter_creation_operation_id:record.operation_id}:{}), save_model: false, timeout_ms: timeout(task) } });
    // Preparation writes the immutable session/scope binding on the parent.
    task = await gateway.taskStore.getTask(task.task_id, { includePrivate: true });
    record = { ...task.private.parameter_creation, review_task_id: started.task_id };
    task = await persist(gateway, task, record);
    const child = await gateway.taskStore.getTask(started.task_id, { includePrivate: true });
    return parentResult(gateway, task, record, child);
  }
  let review = await gateway.taskStore.getTask(record.review_task_id, { includePrivate: true });
  if (!reconcileOnly && submit && !review.private?.mutation_finalization && ['awaiting_input', 'awaiting_review', 'approved'].includes(review.state)) {
    if (!idempotencyKey) fail('INVALID_ARGUMENT', 'Native review execution requires a stable submit idempotency key.');
    await gateway.submit({ task_id: review.task_id, idempotency_key: `${task.task_id}:review:${idempotencyKey}`,
      input: { ...(input.session_contract ? { session_contract: input.session_contract } : {}), ...(input.note ? { note: input.note } : {}) } });
  } else if (!['failed', 'cancelled', 'expired', 'completed'].includes(review.state)) {
    await gateway.resume({ task_id: review.task_id });
  }
  review = await gateway.taskStore.getTask(record.review_task_id, { includePrivate: true });
  task = await gateway.taskStore.getTask(task.task_id, { includePrivate: true });
  record = copy(task.private.parameter_creation);
  if (review.state !== 'completed') return parentResult(gateway, task, record, review);
  const observed = await readOriginalDocument(gateway, task, record.binding, review.result.model_revision_after);
  const root = observed.recursive_index.find(row => row.entity_path === record.binding.root_path);
  const native = root?.native_procedure ?? observed.entities.find(row => String(row.persistent_id) === String(root?.persistent_id))?.native_procedure;
  const attach = record.binding.operations.at(-1);
  if (native?.output_edit_guard?.regeneration_allowed === false) {
    return parentResult(gateway, task, record, review, { guard:native.output_edit_guard,
      error:normalizeAgentError(new AgentContractError('OPERATION_NOT_ALLOWED', 'Output protected. Keep the current result. Read-only inspection and native editing remain available.')) });
  }
  if (!nativeProcedureMatchesReviewedParameters(native, attach)) fail('MODEL_REVISION_MISMATCH', 'Native attachment has no matching observed procedure and parameters.');
  return parentResult(gateway, task, record, review, { native });
}

async function readOriginalDocument(gateway, task, binding, expectedRevision) {
  const observed = await gateway.bridge.adopt_open_model({ runtime: 'queue', read_only: true, recursive: true, recursive_limit: 5000, timeoutMs: timeout(task) });
  if (!observed.model_revision_complete || observed.recursive_truncated !== false || !Array.isArray(observed.recursive_index)) {
    fail('MODEL_REVISION_INCOMPLETE', observed.recursive_truncated === true
      ? 'Occurrence inventory truncated at the 5000 record limit. Check the original model read-only. Do not rebuild.'
      : 'Native creation needs a complete occurrence inventory and model revision.');
  }
  if (observed.document_id !== binding.document_id || observed.session_id !== binding.session_id) {
    fail('MODEL_IDENTITY_MISMATCH', 'Continue in the original input-creation document session.');
  }
  if (observed.model_revision !== expectedRevision) fail('MODEL_REVISION_MISMATCH', 'Input geometry changed after creation or review; existing geometry is preserved.');
  return observed;
}

export async function prepareParameterCreationEdit(gateway, task) {
  if (Object.keys(task.inputs).some(key => !['parameter_creation_task_id', 'parameter_creation_operation_id', 'runtime', 'save_model', 'timeout_ms', 'session_contract', 'connection_task_id'].includes(key))
    || task.inputs.runtime !== 'queue' || task.inputs.save_model !== false) fail('INVALID_ARGUMENT', 'Parameter attachment accepts only its immutable parent creation binding.');
  let parent = await gateway.taskStore.getTask(task.inputs.parameter_creation_task_id, { includePrivate: true });
  let record = parent.private?.parameter_creation;
  if (parent.intent !== 'create_model' || !['understanding','awaiting_input'].includes(parent.state) || !record || record.source_hash !== sourceHash(parent.inputs)
    || record.review_task_id && record.review_task_id !== task.task_id
    || (record.operation_id || null) !== (task.inputs.parameter_creation_operation_id || null)) fail('PLAN_HASH_MISMATCH', 'Missing or mismatched parameter creation source.');
  const capabilities = (await gateway.bridge.get_capabilities({runtime:'queue', timeoutMs:timeout(parent)})).runtime;
  const {selection:selected} = evaluateParameterInput(parent.inputs, 'queue', capabilities);
  if (sha256Canonical(selected.design) !== sha256Canonical(record.design)) fail('PLAN_HASH_MISMATCH', 'The native parameter design changed.');
  const creation = await gateway.taskStore.getTask(record.creation_task_id, { includePrivate: true });
  const committed = creation.private?.creation;
  if (creation.state !== 'completed' || !committed?.round?.snapshot || committed.runtime !== 'queue' || creation.inputs.code !== parent.inputs.code
    || committed.round.snapshot.model_revision !== record.input_revision) fail('PLAN_HASH_MISMATCH', 'Parameter attachment requires the original committed input creation.');
  const session = creation.inputs.session_contract;
  if (!session?.session_id || !session?.document_id) fail('MODEL_IDENTITY_UNAVAILABLE', 'The input creation document session is missing.');
  const observed = await readOriginalDocument(gateway, parent, session, record.input_revision);
  const mapped = committed.identity_map?.[record.design.target_id];
  if (!mapped) fail('OPERATION_NOT_ALLOWED', 'Native target was not allocated by this input creation.');
  const roots = observed.entities.filter(row => (row.id ?? row.reference) === mapped && row.entity_type === 'component_instance');
  if (roots.length !== 1) fail('OPERATION_NOT_ALLOWED', 'Expected exactly one newly created root component.');
  const rootPath = `pid:${roots[0].persistent_id}`;
  const within = row => row.entity_path === rootPath || row.entity_path?.startsWith(rootPath + '.');
  const root = observed.recursive_index.find(row => row.entity_path === rootPath);
  if (!root || root.native_procedure || roots[0].native_procedure) fail('OPERATION_NOT_ALLOWED', 'Native attachment requires the unchanged ordinary input root.');
  // Unwrapping a nested group edits its parent definition. Every occurrence of
  // every participating ancestor must remain within this one new root.
  const descendants = observed.recursive_index.filter(within);
  for (const row of descendants) {
    const definition = row.entity_definition_persistent_id;
    if (!definition) continue;
    const peers = observed.recursive_index.filter(candidate => candidate.entity_definition_persistent_id === definition);
    if (peers.some(candidate => !within(candidate)) || (row.entity_definition_occurrence_count || row.affected_instance_count || 1) > peers.length) {
      fail('OPERATION_NOT_ALLOWED', 'A procedural input definition is shared outside the new target root or its occurrence inventory is incomplete.');
    }
  }
  const operations = [];
  for (const logical of record.design.input_groups || []) {
    const actual = committed.identity_map?.[logical];
    const matches = descendants.filter(row => (row.id ?? row.reference) === actual && row.entity_type === 'group');
    if (!actual || matches.length !== 1 || matches[0].entity_path === rootPath) fail('OPERATION_NOT_ALLOWED', 'Each input group must be one newly created descendant of the selected root.');
    operations.push({ op: 'explode_entity', entity_path: matches[0].entity_path,
      edit_scope: 'component_definition', instance_policy: 'definition_wide', confirmed: true });
  }
  // Deep groups first; no reference is lost because an ancestor was exploded.
  operations.sort((a, b) => b.entity_path.split('.').length - a.entity_path.split('.').length);
  operations.push({ op: 'native_procedure_attach', entity_path: rootPath, instance_policy: 'single',
    procedure_type: record.design.procedure_type, parameters: copy(record.design.parameters) });
  const binding = { version: 'parameter-creation-binding.v1', parent_task_id: parent.task_id, creation_task_id: creation.task_id,
    design_hash: sha256Canonical(record.design), ...(record.operation_id?{operation_id:record.operation_id,design_revision:record.design_revision}:{}), document_id: session.document_id, session_id: session.session_id,
    root_path: rootPath, model_key: modelKeyForIdentity(modelIdentityForAdoption(observed)), model_revision: record.input_revision,
    operations };
  if (record.binding && sha256Canonical(record.binding) !== sha256Canonical(binding)) fail('PLAN_HASH_MISMATCH', 'The bound native input scope changed.');
  record = { ...record, binding, review_task_id: task.task_id };
  await persist(gateway, parent, record);
  return { binding, operations, targets: operations.map(({ op, parameters, procedure_type, confirmed, ...target }) => target) };
}

export async function assertParameterCreationExecution(gateway, task, input) {
  const binding = task.private?.parameter_creation_binding;
  if (!binding) return;
  if (input.session_contract?.document_id !== binding.document_id || input.session_contract?.session_id !== binding.session_id) {
    fail('MODEL_IDENTITY_MISMATCH', 'Native attachment must stay in its input-creation document session.');
  }
  const prepared = await prepareParameterCreationEdit(gateway, task);
  if (sha256Canonical(prepared.binding) !== sha256Canonical(binding)
    || sha256Canonical(task.private.existing_edit_plan.dsl_document.operations) !== sha256Canonical(binding.operations)) {
    fail('PLAN_HASH_MISMATCH', 'The reviewed native attachment no longer matches its creation source.');
  }
}

export async function parameterCreationError(gateway, task, error) {
  if (task.state === 'awaiting_input') task = await gateway.taskStore.transition(task.task_id, 'understanding', {reason:'preserve_parameter_creation_failure_evidence'});
  const record = task.private.parameter_creation;
  const childId = record.review_task_id || record.creation_task_id;
  const child = childId ? await gateway.taskStore.getTask(childId, {includePrivate:true}) : null;
  return parentResult(gateway, task, record, child, {error:normalizeAgentError(error)});
}


const CORRECTION_VERSION = 'parameter-preflight-correction.v1';
const CORRECTION_FIELDS = ['parameter_design','code','modeling_mode'];
const parameterOperationId = (task, hash, revision) => `parameter-operation:${sha256Canonical({task_id:task.task_id,input_hash:hash,revision}).slice(7)}`;
async function sealPreflight(gateway, value) {
  const {integrity_hmac, ...body} = value;
  return {...body, integrity_hmac:await gateway.taskStore.mutationReceiptLedger.sign(body)};
}
async function assertPreflightProof(gateway, task, value) {
  const {integrity_hmac, ...body} = value || {};
  if (body.version !== CORRECTION_VERSION || body.task_id !== task.task_id || body.dispatch_state !== 'not_dispatched'
    || body.input_hash !== sourceHash(task.inputs) || integrity_hmac !== await gateway.taskStore.mutationReceiptLedger.sign(body)) {
    fail('PLAN_HASH_MISMATCH', 'The server preflight proof no longer matches this task and its unchanged input.');
  }
}

// Absence of these server journals is checked in addition to the in-process
// validator error brand. Both ordinary creation and native orchestration write
// their journals before dispatch, so an executed/approved source cannot enter
// this correction path, even if it later reports INVALID_ARGUMENT.
async function hasNoParameterDispatch(gateway, task) {
  if (task.intent !== 'create_model' || !['understanding','awaiting_input'].includes(task.state)
    || task.inputs.task || task.inputs.scene_plan || task.inputs.source_image_model
    || task.history?.some(entry => ['awaiting_review','approved','executing','verifying','completed'].includes(entry.to))
    || ['creation','parameter_creation','existing_edit_plan','approval_challenge','image_model_creation','common_task','mutation_finalization','late_timber_claim_id']
      .some(key => task.private?.[key]) || task.result?.approval_challenge) return false;
  try { return !(await gateway.taskStore.loadTaskMutationReceipt(task.task_id,{allowMissing:true})); }
  catch { return false; }
}

export async function recoverParameterDesignPreflight(gateway, task, error) {
  if (!isParameterDesignInputError(error)) return null;
  if (task.intent === 'preflight_model' && task.state === 'understanding') {
    // This read-only check owns no creation journal or correction authority.
    return gateway.taskStore.transition(task.task_id,'awaiting_input',{reason:'native_preflight_invalid',patch:{
      last_error:normalizeAgentError(error),next_action:{action:'correct_input',tool:'submit_agent_task_input',task_id:task.task_id},
      result:{kind:'parameter_design_preflight_error',dispatch_state:'not_dispatched',geometry_created:false,native_generated:false,
        field_errors:copy(error.details.field_errors),control_contract:error.controlContract}
    }});
  }
  if (!await hasNoParameterDispatch(gateway, task)) return null;
  const previous = task.private?.parameter_design_preflight;
  if (previous) {
    if (!['rejected','validating'].includes(previous.status)) return null;
    await assertPreflightProof(gateway, task, previous);
  }
  const revision = previous?.revision || 0;
  const hash = sourceHash(task.inputs);
  const proof = await sealPreflight(gateway, {version:CORRECTION_VERSION,task_id:task.task_id,status:'rejected',
    revision,input_hash:hash,operation_id:parameterOperationId(task,hash,revision),dispatch_state:'not_dispatched',
    correction_token:`parameter-correction:${randomUUID()}`,previous_attempts:previous?.previous_attempts || []});
  const fieldErrors = copy(error.details.field_errors);
  const next_action = {action:'correct_parameter_design',tool:'submit_agent_task_input',task_id:task.task_id,
    required:['parameter_correction_token','new idempotency_key','corrected complete parameter_design or code'],
    reason:'Only this server-proven pre-dispatch parameter input may be corrected in the same task.'};
  const normalized = {...normalizeAgentError(error),next_action};
  const patch = {last_error:normalized,private:{...task.private,parameter_design_preflight:proof},next_action,
    result:{kind:'parameter_design_preflight_error',geometry_created:false,native_generated:false,dispatch_state:'not_dispatched',
      field_errors:fieldErrors,correction:{token:proof.correction_token,revision,operation_id:proof.operation_id,
        allowed_fields:CORRECTION_FIELDS,requires_new_idempotency_key:true},
      control_contract:error.controlContract}};
  return task.state === 'awaiting_input' ? gateway.taskStore.update(task.task_id,patch)
    : gateway.taskStore.transition(task.task_id,'awaiting_input',{reason:'parameter_preflight_input_correction_available',patch});
}

// Call only after the submission idempotency lookup. Exact historical requests
// replay their original result, while a changed request cannot consume an old
// token or the original operation's signed approval.
export async function submitParameterDesignCorrection(gateway, task, input) {
  const proof = task.private?.parameter_design_preflight;
  const requested = Object.hasOwn(input,'parameter_correction_token');
  if (!requested && proof?.status !== 'rejected') return null;
  if (!requested || proof?.status !== 'rejected' || task.state !== 'awaiting_input' || !await hasNoParameterDispatch(gateway,task)) {
    fail('INVALID_ARGUMENT','This task has no usable pre-dispatch parameter correction. Preserve its existing receipt and continue the recorded task; do not rewrite dispatched input.');
  }
  await assertPreflightProof(gateway,task,proof);
  if (input.parameter_correction_token !== proof.correction_token) fail('INVALID_ARGUMENT','The parameter correction token is stale or does not belong to this exact preflight. Read the current task and use its current correction token with a new idempotency key.');
  if (Object.keys(input).some(key=>![...CORRECTION_FIELDS,'parameter_correction_token','runtime','session_contract','connection_task_id','note'].includes(key))
    || input.runtime !== undefined && input.runtime !== task.inputs.runtime || !CORRECTION_FIELDS.some(key=>Object.hasOwn(input,key))) {
    fail('INVALID_ARGUMENT','A correction replaces code, modeling_mode or the complete parameter_design. Only the declared correction fields and same-runtime connection are accepted; the target scope is revalidated before dispatch, and approval inputs cannot be substituted.');
  }
  const {parameter_correction_token,...replacement} = input;
  const inputs = {...task.inputs,...replacement};
  if (replacement.modeling_mode === 'static_geometry' && !Object.hasOwn(replacement,'parameter_design')) delete inputs.parameter_design;
  const revision = proof.revision + 1;
  const hash = sourceHash(inputs);
  const corrected = await sealPreflight(gateway,{version:CORRECTION_VERSION,task_id:task.task_id,status:'validating',
    revision,input_hash:hash,operation_id:parameterOperationId(task,hash,revision),dispatch_state:'not_dispatched',correction_token:null,
    previous_attempts:[...proof.previous_attempts,{revision:proof.revision,input_hash:proof.input_hash,operation_id:proof.operation_id,
      proof_hash:sha256Canonical(proof)}]});
  return gateway.taskStore.transition(task.task_id,'understanding',{reason:'parameter_preflight_correction_submitted',patch:{
    inputs,private:{...task.private,parameter_design_preflight:corrected},last_error:null,result:null,
    next_action:{action:'continue_server_work'}}});
}

export async function resumeParameterDesignPreflight(gateway, task) {
  if (!['validating','accepted'].includes(task.private?.parameter_design_preflight?.status) || !await hasNoParameterDispatch(gateway,task)) return null;
  await assertPreflightProof(gateway,task,task.private.parameter_design_preflight);
  return gateway.createModel(task);
}
