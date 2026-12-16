import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PRODUCT_VERSION } from '../src/version.mjs';
import { SketchUpBridge } from '../src/bridge.mjs';
import { MockRuntime } from '../src/mock-runtime.mjs';
import { getRuntimeCapabilities } from '../src/capabilities.mjs';
import { sha256Canonical } from '../src/agent-contract.mjs';
import { modelInfoFromSnapshot } from '../src/model-inspection.mjs';
import { existingModelEditApprovalReviewContext, observeExistingModelEditExecutionState, validateExistingModelEditOperations } from '../src/existing-model-editing.mjs';

// Transport/geometry fixtures only. The real Gateway, private approval store,
// Session Contract, reviewed plan and durable receipt path remain in use.
// This test never starts SketchUp, publishes a queue request, or grants a live
// approval. Synthetic trusted decisions are isolated under its temporary root.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-procedures-gateway-'));
const update = { op: 'native_procedure_update', target_id: 'screen', instance_policy: 'single', parameters: { count: 18 } };
const attach = { op: 'native_procedure_attach', target_id: 'screen', instance_policy: 'single', procedure_type: 'copy_along', parameters: { distribution: 'count', count: 17 } };
const recompute = { op: 'native_procedure_recompute', target_id: 'screen', instance_policy: 'single' };
const code = operations => JSON.stringify({ version: 1, units: 'mm', operations });
try {
  const mock = new MockRuntime({ sessionPath: path.join(root, 'geometry.json') });
  const baseline = await mock.buildModel(code([
    { op: 'component_definition', name: 'Screen', size: [100, 100, 100] },
    { op: 'component_instance', id: 'screen', name: 'Screen', definition: 'Screen', origin: [0, 0, 0] }
  ]));
  const queue = new NativeQueueFixture(baseline);
  const bridge = new SketchUpBridge({ queueRuntime: queue,
    mock: { sessionPath: path.join(root, 'mock.json') }, agentContract: { rootDir: path.join(root, 'tasks') },
    approval: { stateDir: path.join(root, 'approvals') }, sessionContract: { stateDir: path.join(root, 'sessions') },
    executionPolicy: { allowed_runtimes: ['mock', 'queue'], allow_queue_mutation: true,
      allow_direct_expert_queue_mutation: false, auto_approve_risks: [] }
  });
  assert.equal(bridge.executionPolicy.allow_direct_expert_queue_mutation, false);
  await assert.rejects(bridge.build_model({ runtime: 'queue', code: code([update]) }), { code: 'POLICY_DENIED' });
  for (const op of [attach, update, recompute]) {
    const validated = validateExistingModelEditOperations([op]);
    assert.equal(validated.risk_level, 'S3');
    assert.equal(validated.operation_contracts[0].topology, true);
  }
  assert.equal(validateExistingModelEditOperations([{ ...update, instance_policy: 'all' }]).risk_level, 'S3');
  assert.throws(() => validateExistingModelEditOperations([{ ...update, target_id: undefined, entity_path: 'pid:101.102' }]), { code: 'INVALID_ARGUMENT' });
  const { target_id: omitted, ...nested } = update;
  assert.equal(validateExistingModelEditOperations([{ ...nested, entity_path: 'pid:101.102' }]).risk_level, 'S3');
  const prepare = (operation = update, runtime = 'queue') => bridge.prepare_existing_model_edit({
    instruction: 'Offline native procedure fixture.', runtime, operations: [operation], targets: [{ target_id: operation.target_id }], output_dir: path.join(root, 'prepare')
  });
  await assert.rejects(prepare(update, 'mock'), { code: 'OPERATION_NOT_ALLOWED' });
  queue.available = false;
  await assert.rejects(prepare(), { code: 'OPERATION_NOT_ALLOWED' });
  queue.available = true;
  queue.entityType = 'group';
  await assert.rejects(prepare(), { code: 'OPERATION_NOT_ALLOWED' });
  queue.entityType = 'component_instance';
  queue.native.type_source = 'unavailable';
  await assert.rejects(prepare(), { code: 'OPERATION_NOT_ALLOWED' });
  queue.native.type_source = 'bridge_marker';
  queue.locked = true;
  assert.equal((await prepare()).plan.compile_permission, 'blocked');
  queue.locked = false;

  // An exploded control group disappears when its edges move to the parent.
  queue.entityType = 'group';
  const container = {entity_path:'pid:101', edit_scope:'component_definition', instance_policy:'definition_wide'};
  const unwrap = await bridge.prepare_existing_model_edit({runtime:'queue', instruction:'Unwrap the procedural input',
    targets:[container], operations:[{...container, op:'explode_entity', confirmed:true}], output_dir:path.join(root,'unwrap')});
  const beforeUnwrap = await queue.adoptOpenModel();
  const observeUnwrap = (adoption, phase) => observeExistingModelEditExecutionState({
    bridge:{adopt_open_model:async () => adoption}, plan:unwrap.plan, phase
  });
  assert.equal((await observeUnwrap(beforeUnwrap, 'apply_preflight')).summary.exact_target_count, 1);
  await assert.rejects(observeUnwrap(beforeUnwrap, 'gateway_post_apply'), {code:'MODEL_REVISION_INCOMPLETE'});
  const afterUnwrap = {...beforeUnwrap, entities:[], recursive_index:[
    {entity_path:'pid:305', entity_type:'edge'}
  ]};
  assert.equal((await observeUnwrap(afterUnwrap, 'gateway_post_apply')).summary.verified_absent_target_count, 1);
  await assert.rejects(observeUnwrap(afterUnwrap, 'apply_preflight'), {code:'MODEL_REVISION_INCOMPLETE'});

  queue.entityType = 'component_instance';
  const initialNative = queue.native;
  queue.native = null;
  const customAttach = await prepare({...attach, procedure_type:'sample.units.panel', parameters:{side_cm:10, ratio:0.75}});
  const customReview = existingModelEditApprovalReviewContext(customAttach.plan).operations[0].native_procedure;
  assert.deepEqual(customReview.parameter_units, {side_cm:'cm'});
  assert.equal(customReview.length_units, null);
  queue.native = {procedure_type:null, type_source:'unavailable', mutable:false, parameters_native:{gap:7}};
  const unknownDetach = await prepare({...recompute, op:'native_procedure_detach', retain:'output'});
  const detachReview = existingModelEditApprovalReviewContext(unknownDetach.plan).operations[0].native_procedure;
  assert.equal(detachReview.length_units, null);
  assert.equal(detachReview.parameter_units, undefined);
  queue.native = initialNative;

  // Both addressing modes bind the target scope into the same reviewed plan.
  const nestedPlan = await bridge.prepare_existing_model_edit({runtime:'queue', instruction:'Read path and preview edit',operations:[{...nested, entity_path:'pid:101', instance_policy:'single'}],output_dir:path.join(root,'nested')});
  assert.deepEqual(nestedPlan.plan.targets[0].entity.native_procedure_review.affected_paths,['pid:101']);
  const allPlan = await prepare({...update,instance_policy:'all'});
  assert.equal(allPlan.plan.targets[0].entity.native_procedure_review.instance_policy, 'all');
  const { instance_policy, ...localEdit } = update;
  const localPlan = await prepare(localEdit);
  assert.equal(localPlan.plan.targets[0].entity.native_procedure_review.instance_policy, 'single');
  assert.deepEqual(localPlan.plan.targets[0].entity.native_procedure_review.affected_paths, ['pid:101']);
  let sequence = 0;
  const start = operation => bridge.start_agent_task({ intent: 'reviewed_existing_model_edit',
    instruction: 'Offline reviewed native procedure; preserve the inputs and unrelated roots.', idempotency_key: `native-start-${++sequence}`,
    inputs: { runtime: 'queue', save_model: false, targets: [{ target_id: 'screen' }], operations: Array.isArray(operation) ? operation : [operation] }
  });
  const approveFixture = async taskId => {
    const task = await bridge.taskStore.getTask(taskId, { includePrivate: true });
    await bridge.approvalAuthority.recordTrustedDecision(task.result.approval_challenge,
      { decision: 'approved', user_id: 'offline-test-user', channel: 'local-approval-host.v1', confirmed: true });
  };
  const submit = async (taskId, key, session_contract) => bridge.submit_agent_task_input({ task_id: taskId,
    idempotency_key: key, input: { session_contract } });
  const unapproved = await start(update);
  assert.equal(unapproved.task_state, 'awaiting_review');
  await assert.rejects(bridge.verify_agent_task_authorization_ready({ task_id: unapproved.task_id }), { code: 'APPROVAL_REQUIRED' });
  const unapprovedSubmit = await submit(unapproved.task_id, 'native-no-approval', (await bridge.create_queue_handshake()).session_contract);
  assert.equal(unapprovedSubmit.error.code, 'APPROVAL_REQUIRED');
  assert.equal(queue.builds, 0);

  const tampered = await start(update);
  await approveFixture(tampered.task_id);
  const raw = await bridge.taskStore.getTask(tampered.task_id, { includePrivate: true });
  const alteredPlan = structuredClone(raw.private.existing_edit_plan);
  alteredPlan.dsl_document.operations[0].parameters.count = 999;
  await bridge.taskStore.update(tampered.task_id, { private: { ...raw.private, existing_edit_plan: alteredPlan } });
  await assert.rejects(bridge.verify_agent_task_authorization_ready({ task_id: tampered.task_id }), { code: 'PLAN_HASH_MISMATCH' });
  assert.equal(queue.builds, 0);

  const stale = await start(update);
  await approveFixture(stale.task_id);
  const oldContract = (await bridge.create_queue_handshake()).session_contract;
  queue.revision++;
  const staleSubmit = await submit(stale.task_id, 'native-stale-contract', oldContract);
  assert.equal(staleSubmit.error.code, 'HANDSHAKE_MODEL_REVISION_MISMATCH');
  const stalePlanSubmit = await submit(stale.task_id, 'native-stale-plan', (await bridge.create_queue_handshake()).session_contract);
  assert.equal(stalePlanSubmit.task_state, 'awaiting_review', JSON.stringify(stalePlanSubmit));
  await assert.rejects(bridge.verify_agent_task_authorization_ready({ task_id: stale.task_id }), { code: 'APPROVAL_REQUIRED' });
  assert.equal(queue.builds, 0);

  queue.native = null;
  for (const operation of [attach, { ...update, parameters: { count: 17 } }, recompute]) {
    const planned = await start(operation);
    assert.equal(planned.task_state, 'awaiting_review', JSON.stringify(planned.error));
    const privateTask = await bridge.taskStore.getTask(planned.task_id, { includePrivate: true });
    assert.equal(privateTask.private.existing_edit_plan.targets[0].entity.native_procedure_review.instance_policy, 'single');
    await approveFixture(planned.task_id);
    const contract = (await bridge.create_queue_handshake()).session_contract;
    const key = `native-apply-${operation.op}`;
    const applied = await submit(planned.task_id, key, contract);
    assert.equal(applied.task_state, 'completed', JSON.stringify(applied.error));
    const buildCount = queue.builds;
    const replayed = await submit(planned.task_id, key, contract);
    assert.equal(replayed.idempotent_replay, true);
    assert.equal(queue.builds, buildCount, 'replaying the same reviewed submit must not repeat native generation');
    const receipt = await bridge.taskStore.loadTaskMutationReceipt(planned.task_id);
    assert.ok(receipt, 'the actual Gateway must persist its mutation receipt');
  }
  assert.equal(queue.builds, 3);
  assert.equal(queue.native.parameters.count, 17);
  const roundTrip = [update, { ...update, parameters: { count: 17 } }];
  const planned = await start(roundTrip);
  assert.equal(planned.task_state, 'awaiting_review', JSON.stringify(planned.error));
  const privateTask = await bridge.taskStore.getTask(planned.task_id, { includePrivate: true });
  const plan = privateTask.private.existing_edit_plan;
  assert.equal(plan.targets.length, 1, 'multiple patches of one root must retain one approved target');
  const review = existingModelEditApprovalReviewContext(plan);
  assert.deepEqual(review.operations.map(op => op.native_procedure.parameters.count), [18, 17]);
  assert.deepEqual(review.operations.map(op => op.native_procedure.parameters_before.count), [17, 18]);
  assert.ok(review.operations.every(op => op.native_procedure.instance_policy === 'single' && op.native_procedure.procedure_type === 'copy_along' && op.native_procedure.length_units === 'mm'));
  await approveFixture(planned.task_id);
  const mismatch = await bridge.start_agent_task({intent:'discover',instruction:'Report an old plugin before issuing a connection.',inputs:{topic:'connect',runtime:'queue'}});
  assert.equal(mismatch.error.code,'HANDSHAKE_PLUGIN_VERSION_MISMATCH');
  assert.equal(mismatch.result.version_guidance.plugin_version,'0.4.2');
  assert.equal(mismatch.result.version_guidance.server_version,PRODUCT_VERSION);
  assert.ok(!mismatch.result.connection_task_id);
  assert.equal(queue.builds,3);
  queue.pluginVersion = PRODUCT_VERSION;
  const connection = await bridge.start_agent_task({ intent: 'discover', instruction: 'Connect to the offline queue fixture.', inputs: { topic: 'connect', runtime: 'queue' } });
  assert.equal(connection.task_state, 'completed', JSON.stringify(connection.error));
  assert.ok(!JSON.stringify(connection).includes('session_contract'), 'the default no-files connection response must not expose a signed contract');
  const applied = await bridge.submit_agent_task_input({ task_id: planned.task_id,
    idempotency_key: 'native-round-trip', input: { connection_task_id: connection.task_id } });
  assert.equal(applied.task_state, 'completed', JSON.stringify(applied.error));
  const receipt = await bridge.taskStore.loadTaskMutationReceipt(planned.task_id);
  const evaluationPath = receipt.finalizer.applied_result.iteration.artifacts.evaluation;
  const evaluation = JSON.parse(await fs.readFile(evaluationPath, 'utf8'));
  assert.deepEqual(evaluation.snapshot.native_procedure_results.map(result => result.native_procedure.parameters.count), [18, 17]);
  assert.equal(queue.builds, 4, 'all reviewed patches execute as one guarded native batch');
  assert.equal(queue.native.parameters.count, 17);
  assert.equal(bridge.executionPolicy.allow_direct_expert_queue_mutation, false);
  const pathOperation = {...nested, entity_path:'pid:101', instance_policy:'single', parameters:{count:18}};
  const pathTask = await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'Edit the occurrence path',idempotency_key:'native-path-task',
    inputs:{runtime:'queue',save_model:false,targets:[{entity_path:'pid:101'}],operations:[pathOperation]}});
  await approveFixture(pathTask.task_id);
  const pathApplied = await submit(pathTask.task_id,'native-path-submit',(await bridge.create_queue_handshake()).session_contract);
  assert.equal(pathApplied.task_state,'completed',JSON.stringify(pathApplied.error));
  console.log('Native Gateway: reviewed native operations, fresh native capability, managed metadata, default direct denial, trusted review/session, tamper/stale rejection and replay-safe receipts passed (offline transport fixture).');
} finally { await fs.rm(root, { recursive: true, force: true }); }

function NativeQueueFixture(baseline) {
  this.available = true; this.entityType = 'component_instance'; this.locked = false;
  this.revision = 0; this.builds = 0;
  this.native = { procedure_type: 'copy_along', type_source: 'bridge_marker', mutable: true, parameters: { distribution: 'count', count: 17 } };
  const identity = { document_id: 'offline-native-document', source_path: path.join(root, 'fixture.skp') };
  const capabilities = () => ({ ...getRuntimeCapabilities('queue'), native_procedures: {
    version: 'native-procedures.v1', api_available: this.available, supported_types: this.available ? ['copy_along', 'follow_me', 'solid_tools', 'sample.units.panel'] : [],
    registered_families: [{ id:'sample.units.panel', version:1, parameters: {side_cm:{type:'number',unit:'cm'}, ratio:{type:'number'}} }],
    length_units: 'mm', instance_policies: ['single', 'all'], max_copy_outputs: 10000, zero_gap_supported: false
  } });
  const revision = () => sha256Canonical({ fixture: 'native', revision: this.revision, native: this.native });
  const snapshot = () => {
    const s = structuredClone(baseline);
    s.instances[0] = { ...s.instances[0], persistent_id: '101', native_procedure: structuredClone(this.native), locked: this.locked };
    return { ...s, model_revision: revision(), model_revision_complete: true };
  };
  this.getCapabilities = async () => capabilities();
  this.diagnostics = async () => ({ kind: 'queue_diagnostics', queue_state: 'idle', requests: [], processing: [] });
  this.getSessionState = async () => ({ ...getRuntimeCapabilities('queue'),
    kind: 'queue_session_state', runtime: 'queue', session_id: 'offline-native-session', document_id: identity.document_id,
    model_identity: identity, model_revision: revision(), model_revision_complete: true, model_revision_total_seen: 1, model_revision_indexed: 1,
    model_revision_strategy: getRuntimeCapabilities('queue').model_revision.strategy,
    model_revision_unique_entity_limit: getRuntimeCapabilities('queue').model_revision.unique_entity_limit,
    model_modified: this.revision > 0, plugin_version: this.pluginVersion || '0.4.2', queue_state: 'idle'
  });
  this.createFreshHandshakeProbe = () => this.getSessionState();
  this.withExclusiveAccess = async callback => callback();
  this.assertIdleForMutation = async () => {};
  this.withMutationGuard = async (guard, callback) => {
    this.guard = guard;
    try { return await callback(); } finally { this.guard = null; }
  };
  this.inspectModel = async () => ({ kind: 'inspect_model', runtime: 'queue', snapshot: snapshot(),
    model_info: modelInfoFromSnapshot(snapshot(), { runtime: 'queue', sourcePath: identity.source_path }), selection: [] });
  this.getModelInfo = async () => (await this.inspectModel()).model_info;
  this.adoptOpenModel = async () => {
    const entry = { ...snapshot().instances[0], entity_type: this.entityType, edit_scope: 'top_level', editable: true,
      reference: 'screen', allowed_operations: ['rename', 'replace_component_definition', 'explode_entity'], effective_locked: this.locked };
    return { kind: 'adopt_open_model', runtime: 'queue', read_only: true, model_identity: identity, document_id: identity.document_id,
      model_revision: revision(), model_revision_complete: true, model_revision_total_seen: 1, model_revision_indexed: 1,
      model_info: await this.getModelInfo(), snapshot: snapshot(), entities: [entry],
      recursive_index: [{ ...entry, entity_path: 'pid:101', affected_instance_count: 1, shared_definition: false }],
      recursive: true, recursive_truncated: false, recursive_total_seen: 1 };
  };
  this.setSelection = async () => ({ kind: 'set_selection', runtime: 'queue', selection: [{ id: 'screen', persistent_id: '101', name: 'Screen', entity_type: 'component_instance' }] });
  this.getSelection = async () => ({ kind: 'get_selection', runtime: 'queue', selection: [] });
  this.buildModel = async value => {
    assert.ok(this.guard, 'the real Gateway must establish a transport guard');
    assert.equal(this.guard.model_revision, revision(), 'the simulated transport checks the real Session Contract revision');
    const results = [];
    for (const operation of JSON.parse(value).operations) {
      assert.equal(operation.instance_policy, 'single');
      if (operation.entity_path) {
        assert.equal(operation.entity_path,'pid:101');
        assert.equal(operation.instance_policy,'single');
        assert.ok(!Object.hasOwn(operation,'edit_scope'));
      } else assert.equal(operation.target_id, 'screen');
      if (operation.op === 'native_procedure_attach') this.native = { procedure_type: operation.procedure_type, type_source: 'bridge_marker', mutable: true, parameters: operation.parameters };
      if (operation.op === 'native_procedure_update') this.native.parameters = { ...this.native.parameters, ...operation.parameters };
      results.push({ operation: operation.op, native_procedure: structuredClone(this.native), entity_path_after: 'pid:101' });
    }
    this.revision++; this.builds++;
    return { ...snapshot(), native_procedure_results: results,
      mutation_receipt: { version: 'mutation-receipt.v1', kind: 'sketchup_mutation_receipt', operation: 'build_model', commit_state: 'committed', committed_at: new Date().toISOString() } };
  };
}
