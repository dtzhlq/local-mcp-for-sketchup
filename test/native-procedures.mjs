import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SketchUpBridge } from '../src/bridge.mjs';
import { MockRuntime } from '../src/mock-runtime.mjs';
import { expandDslCode } from '../src/dsl-expansion.mjs';
import { getRuntimeCapabilities, OPERATION_REGISTRY } from '../src/capabilities.mjs';
import { prepareAgentGatewayCreationDsl, prepareTaskOwnedCreationDsl } from '../src/agent-dsl-policy.mjs';
import { modelInfoFromSnapshot, entityListFromSnapshot } from '../src/model-inspection.mjs';
import { NATIVE_PROCEDURE_OPERATIONS, assertNativeProcedureRuntime } from '../src/native-procedures.mjs';
import { getDocs } from '../src/docs.mjs';

const code = operations => JSON.stringify({ version: 1, units: 'mm', operations });
const attach = { op: 'native_procedure_attach', target_id: 'screen', procedure_type: 'copy_along', instance_policy: 'single', parameters: { distribution: 'distance', distance: 900 } };
const update = { op: 'native_procedure_update', entity_path: 'pid:12.34', instance_policy: 'all', parameters: { gap: 300 } };
const recompute = { op: 'native_procedure_recompute', target_id: 'screen', instance_policy: 'single' };
const invalid = operation => assert.throws(() => expandDslCode(code([operation])), error => error.code === 'INVALID_ARGUMENT');
const nativeCapabilities = () => ({ ...getRuntimeCapabilities('queue'), native_procedures: {
  version: 'native-procedures.v1', api_available: true, supported_types: ['copy_along', 'follow_me', 'solid_tools'],
  length_units: 'mm', instance_policies: ['single', 'all']
} });

const docs = getDocs({ topic: 'native_procedures' });
assert.equal(docs.truncated, false, 'the complete native procedure contract must fit the default documentation response');
assert.ok(docs.available_topics.includes('native_procedures'));
assert.match(getDocs().content, /get_docs\(\{topic:"native_procedures"\}\)/);
for (const op of NATIVE_PROCEDURE_OPERATIONS) assert.ok(docs.content.includes(op));
for (const term of ['max_copy_outputs=10000', 'gap=0 uses', 'bridge_marker', 'Never reuse an old handshake', 'Exit component editing']) assert.ok(docs.content.includes(term), `native docs must include ${term}`);
const documentedOperations = docs.content.match(/```json\n([\s\S]*?)\n```/)[1].split('\n').map(line => JSON.parse(line));
assert.deepEqual(expandDslCode(code(documentedOperations)).document.operations, documentedOperations);

for (const operation of [attach, update, recompute,
  { ...attach, parameters: { placement_mode: 'corners' } },
  { ...attach, parameters: { distribution: 'count', count: 2 } },
  { ...attach, parameters: { distribution: 'count', count: 10000 } },
  { ...attach, parameters: { distribution: 'gap', gap: 300 } },
  { ...attach, procedure_type: 'follow_me', parameters: {} },
  { ...attach, procedure_type: 'solid_tools', parameters: { operation: 'subtract', reverse: false, preserve_target_structure: true } }
]) assert.deepEqual(expandDslCode(code([operation])).document.operations[0], operation);

// No silent coercion, aliases, arbitrary parameters, ambiguous targets or shared-definition defaults.
invalid({ ...attach, target_id: undefined });
invalid({ ...attach, entity_path: 'pid:42' });
invalid({ ...attach, instance_policy: undefined });
invalid({ ...attach, instance_policy: 'definition_wide' });
invalid({ ...update, entity_path: 'pid:12/pid:34' });
invalid({ ...attach, script: 'arbitrary Ruby' });
invalid({ ...attach, procedure_type: 'custom' });
invalid({ ...attach, parameters: { distribution: 'distance', distance: '900' } });
invalid({ ...attach, parameters: { distribution: 'count', count: 1 } });
invalid({ ...attach, parameters: { distribution: 'count', count: 10001 } });
invalid({ ...attach, parameters: { distribution: 'count', count: 2.5 } });
invalid({ ...attach, parameters: { distribution: 'gap', gap: -1 } });
for (const operation of [{ ...attach, parameters: { distribution: 'gap', gap: 0 } }, { ...update, parameters: { gap: 0 } }]) {
  assert.deepEqual(expandDslCode(code([operation])).document.operations[0], operation);
}
invalid({ ...attach, parameters: { distribution: 'distance', distance: 0 } });
invalid({ ...attach, parameters: { distribution: 'distance' } });
invalid({ ...attach, parameters: { distribution: 'distance', distance: 900, orientation: 'face_normal' } });
invalid({ ...attach, parameters: { distribution: 'count', count: 3, exact_spacing: 1 } });
invalid({ ...attach, parameters: { distribution: 'count', count: 3, unknown_control: 1 } });
invalid({ ...attach, procedure_type: 'follow_me', parameters: { count: 3 } });
invalid({ ...attach, procedure_type: 'solid_tools', parameters: {} });
invalid({ ...attach, procedure_type: 'solid_tools', parameters: { operation: 'trim' } });
invalid({ ...update, parameters: {} });
invalid({ ...update, parameters: { count: 3, reverse: true } });
invalid({ ...recompute, parameters: {} });
assert.throws(() => expandDslCode(code([{ op: 'component_definition', name: 'nested', operations: [attach] }])), /cannot be embedded/);

// Installed extensions own their parameter meanings and units. A key such as
// "count" can have a different valid range than native Copy Along.
const familyId = 'test.widgets.panel';
const custom = { ...attach, procedure_type: familyId, parameters: {count: 1} };
const customCap = nativeCapabilities();
customCap.native_procedures.supported_types = [...customCap.native_procedures.supported_types, familyId];
customCap.native_procedures.registered_families = [{id: familyId, parameters: {count:{type:'integer',minimum:1,maximum:10}}}];
assert.doesNotThrow(() => assertNativeProcedureRuntime({operations:[custom]}, 'queue', customCap));
assert.throws(() => assertNativeProcedureRuntime({operations:[custom]}, 'queue', nativeCapabilities()), {code:'OPERATION_NOT_ALLOWED'});
assert.throws(() => assertNativeProcedureRuntime({operations:[{...custom,parameters:{count:11}}]}, 'queue', customCap), {code:'INVALID_ARGUMENT'});
customCap.native_procedures.registered_families[0].parameters.count.required = true;
assert.throws(() => assertNativeProcedureRuntime({operations:[{...custom,parameters:{}}]}, 'queue', customCap), {code:'INVALID_ARGUMENT'});
customCap.native_procedures.registered_families[0].parameters.count.default = 1;
assert.doesNotThrow(() => assertNativeProcedureRuntime({operations:[{...custom,parameters:{}}]}, 'queue', customCap));
customCap.native_procedures.detach_available = false;
assert.throws(() => assertNativeProcedureRuntime({operations: [{...recompute, op:'native_procedure_detach', retain:'output'}]}, 'queue', customCap), {code:'OPERATION_NOT_ALLOWED'});
const controls = {op:'native_procedure_edit_controls', target_id:'screen', instance_policy:'single', controls:{path:[[0,0,0],[2,3,4]],profiles:[[[0,0,0],[2,0,0],[0,2,0]], [[0,0,5],[2,0,5],[0,2,5]]]}};
assert.deepEqual(expandDslCode(code([controls])).document.operations, [controls]);
invalid({...controls,controls:{path:[[0,0,0],[2,3,4],[0,0,0]]}});
invalid({...recompute,op:'native_procedure_detach'});
for (const retain of ['input','output']) assert.doesNotThrow(() => expandDslCode(code([{...recompute,op:'native_procedure_detach',retain}])));

// The new expert DSL operations do not widen either additive creation route.
for (const operation of [attach, update, recompute]) {
  assert.throws(() => prepareAgentGatewayCreationDsl(code([operation])), error => error.code === 'OPERATION_NOT_ALLOWED');
  assert.throws(() => prepareTaskOwnedCreationDsl(code([operation]), { taskId: 'task_12345678-1234-1234-1234-123456789abc' }), error => error.code === 'OPERATION_NOT_ALLOWED');
}
for (const op of NATIVE_PROCEDURE_OPERATIONS) {
  assert.equal(OPERATION_REGISTRY[op].runtime_support.mock, 'unsupported');
  assert.equal(OPERATION_REGISTRY[op].component_scope.status, 'unsupported');
  assert.ok(!getRuntimeCapabilities('mock').supported_operations.includes(op));
}
assert.throws(() => assertNativeProcedureRuntime({ operations: [attach] }, 'queue', getRuntimeCapabilities('queue')), error => error.code === 'OPERATION_NOT_ALLOWED');
assert.throws(() => assertNativeProcedureRuntime({ operations: [attach] }, 'queue', { ...nativeCapabilities(), native_procedures: { ...nativeCapabilities().native_procedures, length_units: 'inch' } }), error => error.code === 'OPERATION_NOT_ALLOWED');

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'alma-native-procedures-'));
try {
  const sessionPath = path.join(directory, 'mock.json');
  const mock = new MockRuntime({ sessionPath });
  await mock.buildModel(code([{ op: 'box', name: 'untouched', origin: [0, 0, 0], size: [100, 100, 100] }]));
  const baseline = await fs.readFile(sessionPath, 'utf8');
  await assert.rejects(() => mock.buildModel(code([{ op: 'reset' }, attach])), error => error.code === 'OPERATION_NOT_ALLOWED');
  assert.equal(await fs.readFile(sessionPath, 'utf8'), baseline, 'unsupported native batch must preserve the complete mock document');

  // A stubbed authorized queue verifies dispatch gating without touching SketchUp.
  const bridge = new SketchUpBridge({ mock: { sessionPath }, agentContract: { rootDir: path.join(directory, 'tasks') }, liveMutationAuthorization: { test_only: true } });
  let descriptor = getRuntimeCapabilities('queue');
  let capabilityReads = 0, builds = 0, dispatched = null;
  const nativeResult = { operation: 'native_procedure_update', instance_policy: 'single', persistent_id_before: '34', persistent_id_after: '56', entity_path_before: 'pid:12.34', entity_path_after: 'pid:12.56', affected_paths_before: ['pid:12.34', 'pid:13.34'], affected_paths_after: ['pid:12.56'], native_procedure: { procedure_type: 'copy_along', parameters: { distance: 900 } } };
  const runtime = { getCapabilities: async () => { capabilityReads++; return descriptor; }, buildModel: async value => { builds++; dispatched = JSON.parse(value); return { instances: [{ native_procedure: { procedure_type: 'copy_along', parameters: { distance: 900 } } }], native_procedure_results: [nativeResult] }; } };
  bridge.selectRuntime = () => runtime;
  bridge.runtimeCapabilitiesCache.set('queue', nativeCapabilities());
  await assert.rejects(() => bridge.build_model({ runtime: 'queue', code: code([attach]) }), error => error.code === 'OPERATION_NOT_ALLOWED');
  assert.equal(builds, 0, 'a cached success must not permit dispatch to an older installed runtime');
  descriptor = nativeCapabilities();
  const result = await bridge.build_model({ runtime: 'queue', code: code([attach, update, recompute]) });
  assert.equal(builds, 1);
  assert.equal(dispatched.operations[0].parameters.distance, 900, 'JS must keep lengths in millimeters for the Ruby boundary');
  assert.equal(result.snapshot.instances[0].native_procedure.parameters.distance, 900);
  assert.deepEqual(result.snapshot.native_procedure_results, [nativeResult], 'build_model must preserve post-isolation paths and native results for follow-up edits');
  descriptor = { ...nativeCapabilities(), native_procedures: { ...nativeCapabilities().native_procedures, api_available: false, supported_types: [] } };
  await assert.rejects(() => bridge.build_model({ runtime: 'queue', code: code([recompute]) }), error => error.code === 'OPERATION_NOT_ALLOWED');
  assert.equal(builds, 1);
  assert.equal(capabilityReads, 3, 'each native batch must check the current installed capability');
  assert.throws(() => assertNativeProcedureRuntime({ operations: [attach] }, 'queue', { ...nativeCapabilities(), supported_operations: [] }), error => error.code === 'OPERATION_NOT_ALLOWED');

  const native = { type: 'copy_along', parameters: { distance: 900 } };
  assert.deepEqual(entityListFromSnapshot({ instances: [{ id: 'screen', native_procedure: native }] })[0].native_procedure, native);
  assert.deepEqual(modelInfoFromSnapshot({ native_procedures: [native] }).native_procedures, [native]);
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
process.stdout.write('native procedures: validation, creation isolation, mock rejection, live capability gating and readback preservation passed\n');
