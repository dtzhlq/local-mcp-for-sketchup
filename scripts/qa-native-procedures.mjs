// Explicit, staged native QA. No automatic UI edits, document close, or retries.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { SketchUpBridge } from '../src/bridge.mjs';
import { definitionEntityPath } from '../src/object-identity.mjs';

const [mode = 'inspect', stage = mode, value] = process.argv.slice(2);
assert.ok(['inspect', 'bootstrap', 'fixture', 'update', 'recompute', 'capture', 'save', 'handshake', 'prepare-ui'].includes(mode));
assert.match(stage, /^[a-z0-9-]+$/);
const outputDir = path.resolve(process.env.SKETCHUP_PROCEDURE_QA_DIR || 'output/native-procedures');
const fixture = path.join(outputDir, 'curved-curtain-wall.skp');
const authorizationRef = (process.env.SKETCHUP_QA_AUTHORIZATION_REF || '').trim();
const mutation = !['inspect', 'handshake'].includes(mode);
if (mutation) assert.ok(authorizationRef, 'Explicit user authorization reference is required.');
const bridge = new SketchUpBridge({
  agentContract: { rootDir: path.join(outputDir, 'tasks') },
  approval: { stateDir: path.join(outputDir, 'approval') },
  sessionContract: { serverSessionId: 'native-procedures-qa.v1' },
  executionPolicy: {
    allowed_runtimes: ['mock', 'queue'], allow_queue_mutation: mutation,
    allow_direct_expert_queue_mutation: mutation, auto_approve_risks: [],
    development_model_auto_approval: { enabled: mutation, authorization_ref: authorizationRef,
      allowed_roots: mutation ? [outputDir] : [], allowed_risks: mutation ? ['S1', 'S2', 'S3'] : [],
      max_affected_instances: 100, allow_save_model: mutation },
    resource_limits: { max_operations: 100, max_affected_instances: 100, max_recursive_entities: 20000 }
  }
});
await fs.mkdir(outputDir, { recursive: true });
const opts = { runtime: 'queue', timeoutMs: 60000 };
const write = (name, data) => fs.writeFile(path.join(outputDir, `${name}.json`), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const inspect = () => bridge.inspect_model({ ...opts, includeEntities: true, includeSnapshot: true });
const summary = result => ({ source_path: result.model_info?.source_path,
  procedures: result.snapshot?.instances?.filter(i => i.native_procedure).map(i => ({ id: i.id, name: i.name,
    persistent_id: i.persistent_id, procedure_type: i.native_procedure.procedure_type,
    parameters: i.native_procedure.parameters, control_edges: i.native_procedure.control_summary?.edges?.length,
    controls_truncated: i.native_procedure.control_summary?.truncated,
    output_count: i.native_procedure.output_summary?.direct_entity_count })) });
const mutate = (operation, callback) => bridge.withFreshQueueMutationAuthorization({ operation, timeoutMs: 60000 }, async live => {
  const info = await live.get_model_info(opts);
  assert.equal(info.source_path, fixture, 'Only the dedicated fixture can be changed.');
  return callback(live);
});

const diagnostics = await bridge.queue_diagnostics();
assert.equal(diagnostics.queue.count, 0); assert.equal(diagnostics.processing.count, 0);
assert.equal(diagnostics.responses.count, 0); assert.equal(diagnostics.lock.exists, false);
const caps = await bridge.get_capabilities(opts);
await write(`${stage}-capabilities`, caps);
// Inspection may document an older loaded build while a source update awaits
// restart. Mutations and handshake issuance always require exact compatibility.
if (mode !== 'inspect') assert.equal(caps.runtime.compatibility.ok, true);
assert.equal(caps.runtime.native_procedures?.api_available, true);

if (mode === 'prepare-ui') {
  await mutate('build_model', live => live.build_model({ ...opts, code: JSON.stringify({ version: 1, units: 'mm', operations: [
    { op: 'camera', eye: [10000, -4900, 26000], target: [10000, -4900, 0], up: [0, 1, 0], fov: 35 }
  ] }) }));
  const selected = await mutate('set_selection', live => live.set_selection({ ...opts, targets: ['EDIT_CURVE_PATH'] }));
  await write(stage, selected);
  console.log(JSON.stringify({ selected: 'EDIT_CURVE_PATH', mode }));
} else if (mode === 'inspect') {
  const state = await inspect(); await write(stage, state); console.log(JSON.stringify(summary(state)));
} else if (mode === 'handshake') {
  await write(stage, await bridge.create_queue_handshake({ expires_in_ms: 300000, timeoutMs: 60000 }));
} else if (mode === 'bootstrap') {
  await fs.access(fixture).then(() => { throw new Error('Fixture exists: do not repeat bootstrap.'); }, e => { if (e.code !== 'ENOENT') throw e; });
  const before = await inspect(); await write(`${stage}-before`, before);
  const saved = await bridge.withFreshQueueMutationAuthorization({ operation: 'save_model', timeoutMs: 60000 }, async live => {
    const info = await live.get_model_info(opts);
    assert.equal(info.source_path, null); assert.equal(info.model_modified, false);
    assert.deepEqual(info.totals, before.model_info.totals);
    return live.save_model({ ...opts, path: fixture });
  });
  await write(stage, saved); console.log(JSON.stringify({ fixture, saved: true }));
} else if (mode === 'fixture' || mode === 'update' || mode === 'recompute') {
  const operations = mode === 'fixture' ? curtainWallOperations() : mode === 'update' ? [{
    op: 'native_procedure_update', target_id: 'qa-curtain-mullions', instance_policy: 'single',
    parameters: value?.startsWith('{') ? JSON.parse(value) : { count: Number(value) }
  }] : ['qa-curtain-mullions', 'qa-curtain-glass', 'qa-curtain-bottom', 'qa-curtain-middle', 'qa-curtain-top'].map(target_id => ({
    op: 'native_procedure_recompute', target_id, instance_policy: 'single'
  }));
  await write(`${stage}-request`, { version: 1, units: 'mm', operations });
  if (mode === 'fixture') {
    const current = await inspect();
    assert.equal(current.snapshot.instances.some(i => i.id?.startsWith('qa-curtain-')), false, 'Fixture already exists; inspect before proceeding.');
  }
  await write(`${stage}-before`, await inspect());
  const result = await mutate('build_model', live => live.build_model({ ...opts, code: JSON.stringify({ version: 1, units: 'mm', operations }) }));
  await write(`${stage}-response`, result);
  const after = await inspect(); await write(stage, after);
  console.log(JSON.stringify(summary(after)));
} else if (mode === 'capture') {
  const result = await mutate('capture_view', live => live.capture_view({ ...opts, path: path.join(outputDir, `${stage}.png`),
    view: value || 'iso', width: 1600, height: 1000, zoom_extents: true }));
  await write(stage, result); console.log(JSON.stringify(result));
} else if (mode === 'save') {
  const result = await mutate('save_model', live => live.save_model({ ...opts, path: fixture }));
  await write(`${stage}-response`, result);
  const info = await bridge.get_model_info(opts);
  assert.equal(info.source_path, fixture); assert.equal(info.model_modified, false);
  const bytes = await fs.readFile(fixture);
  const state = await inspect(); await write(stage, state);
  const evidence = { path: fixture, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), info };
  await write(`${stage}-file`, evidence);
  console.log(JSON.stringify({ path: fixture, bytes: bytes.length, sha256: evidence.sha256, model_modified: info.model_modified }));
}

function curtainWallOperations() {
  const points = Array.from({ length: 17 }, (_, i) => [12000 * i / 16, 2200 * Math.sin(Math.PI * i / 16), 0]);
  const def = (name, operations) => ({ op: 'component_definition', name, operations });
  const instance = (name, definition, origin = [0, 0, 0]) => ({ op: 'component_instance', id: name, name, definition, origin });
  const explode = (definition, group) => ({ op: 'explode_entity', entity_path: definitionEntityPath(definition, 'group', group),
    edit_scope: 'component_definition', instance_policy: 'definition_wide', confirmed: true });
  const origin = [4000, 0, 0];
  const operations = [
    { op: 'material', name: 'QA Frame', color: '#25394a' },
    { op: 'material', name: 'QA Glass', color: '#78b8cc', alpha: 0.38 },
    def('qa-path', [{ op: 'curve', id: 'qa-path-wrapper', name: 'qa-path-wrapper', points }]),
    explode('qa-path', 'qa-path-wrapper'),
    def('qa-mullion', [{ op: 'box', name: 'Mullion geometry', origin: [-35, -60, 0], size: [70, 120, 4000], material: 'QA Frame' }]),
    def('qa-mullions-program', [instance('Mullion source', 'qa-mullion'), instance('Mullion path', 'qa-path')]),
    instance('qa-curtain-mullions', 'qa-mullions-program', origin),
    { op: 'native_procedure_attach', target_id: 'qa-curtain-mullions', procedure_type: 'copy_along', instance_policy: 'single',
      parameters: { placement_mode: 'entire_curve', distribution: 'count', count: 13, orientation: 'stairlike', smooth_corners: true } }
  ];
  for (const [name, width, z0, z1, material] of [['glass', 12, 90, 3910, 'QA Glass'],
    ['bottom', 120, 0, 90, 'QA Frame'], ['middle', 100, 1955, 2045, 'QA Frame'], ['top', 120, 3910, 4000, 'QA Frame']]) {
    const profile = `qa-${name}-profile`, program = `qa-${name}-program`, wrapper = `qa-${name}-face`;
    operations.push(def(profile, [{ op: 'face_with_holes', id: wrapper, name: wrapper, origin: [0, 0, 0], plane: 'yz',
      outer: [[-width / 2, z0], [width / 2, z0], [width / 2, z1], [-width / 2, z1]], material }]), explode(profile, wrapper),
      def(program, [instance(`${name} profile`, profile), instance(`${name} path`, 'qa-path')]),
      instance(`qa-curtain-${name}`, program, origin),
      { op: 'native_procedure_attach', target_id: `qa-curtain-${name}`, procedure_type: 'follow_me', instance_policy: 'single', parameters: {} });
  }
  // A separate occurrence of the shared control path makes native UI editing
  // accessible without selecting generated output or using Ruby to move it.
  operations.push(instance('EDIT_CURVE_PATH', 'qa-path', [4000, -6000, 0]),
    { op: 'box', id: 'qa-unrelated-marker', name: 'Unrelated control specimen', origin: [1000, -2000, 0], size: [300, 300, 300], material: 'QA Frame' });
  return operations;
}
