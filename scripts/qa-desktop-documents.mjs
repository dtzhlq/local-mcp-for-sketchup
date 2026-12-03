import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SketchUpBridge } from '../src/bridge.mjs';
import { defaultStateDir } from '../src/paths.mjs';

// Use two dedicated files on the same 2027 bridge. The first can be the
// completed single-document fixture when continuing in the same process.
const [directory, firstName = 'first.skp', mode = 'switch'] = process.argv.slice(2);
assert.ok(['switch', 'close'].includes(mode));
assert.ok(directory && ['first.skp', 'fixture.skp'].includes(firstName),
  'Usage: node scripts/qa-desktop-documents.mjs FIXTURE_DIRECTORY [first.skp|fixture.skp]');
const root = await fs.realpath(directory);
const first = await fs.realpath(path.join(root, firstName));
const second = await fs.realpath(path.join(root, 'second.skp'));
assert.equal(defaultStateDir, path.join(root, 'state'));
const bridge = new SketchUpBridge({
  sessionContract: { stateDir: path.join(root, 'sessions') },
  executionPolicy: { allowed_runtimes: ['queue'], allow_queue_mutation: true, allow_direct_expert_queue_mutation: true }
});
const opts = { runtime: 'queue', timeoutMs: 30000 };
const info = async () => bridge.get_model_info(opts);
assert.equal((await info()).source_path, first);
const caps = (await bridge.get_capabilities(opts)).runtime;
assert.equal(caps.compatibility.ok, true);
assert.equal(caps.plugin.sketchup_version.split('.')[0], '27');
const old = (await bridge.create_queue_handshake({ timeoutMs: 30000, expires_in_ms: 120000 })).session_contract;
await bridge.withFreshQueueMutationAuthorization({ operation: 'open_model', timeoutMs: 30000 }, async live => {
  assert.equal((await live.get_model_info(opts)).source_path, first);
  await live.open_model({ ...opts, path: second });
});
const deadline = Date.now() + 30000;
while ((await info()).source_path !== second && Date.now() < deadline) await delay(250);
assert.equal((await info()).source_path, second);
const now = (await bridge.create_queue_handshake({ timeoutMs: 30000 })).session_contract;
assert.notEqual(now.document_id, old.document_id);
const id = 'mdi-stale-target-probe';
const code = JSON.stringify({ version: 1, units: 'mm', operations: [
  { op: 'box', id, name: id, origin: [0, 0, 0], size: [100, 200, 300] }
] });
let rejection;
await assert.rejects(bridge.build_model({ ...opts, code, session_contract: old }), error => {
  rejection = error.code;
  return rejection === 'HANDSHAKE_DOCUMENT_MISMATCH';
});
const inspect = async () => (await bridge.inspect_model({ ...opts, includeSnapshot: true })).snapshot;
assert.ok(!(await inspect()).groups.some(g => g.id === id));
if (mode === 'close') {
  // The fixture's UI timer closes the named, unchanged second test document.
  await fs.writeFile(path.join(root, 'close-second.request'), second, {flag: 'wx'});
  const deadline = Date.now() + 30000;
  while ((await info()).source_path !== first && Date.now() < deadline) await delay(250);
  assert.equal((await info()).source_path, first);
  await assert.rejects(bridge.build_model({ ...opts, code, session_contract: now }), error => {
    rejection = error.code;
    return rejection === 'HANDSHAKE_DOCUMENT_MISMATCH';
  });
  assert.ok(!(await inspect()).groups.some(g => g.id === id));
  const current = (await bridge.create_queue_handshake({timeoutMs: 30000})).session_contract;
  assert.equal(current.document_id, old.document_id);
  const nativeReport = path.join(root, 'close-read.json');
  while (Date.now() < deadline && !(await fs.stat(nativeReport).catch(() => null))) await delay(100);
  const closed = JSON.parse(await fs.readFile(nativeReport, 'utf8'));
  assert.equal(closed.closed_path, second);
  assert.equal(closed.active, first);
  assert.equal(closed.before, true);
  assert.equal(closed.after, false);
  const evidence = {version: caps.plugin.sketchup_version, closed, rejection, first_document_id: current.document_id,
    closed_document_id: now.document_id, unintended_entities: 0};
  await fs.writeFile(path.join(root, 'verified.json'), JSON.stringify(evidence, null, 2) + '\n', {flag:'wx'});
  console.log(evidence);
} else {
  await bridge.build_model({ ...opts, code, session_contract: now });
  const created = (await inspect()).groups.find(g => g.id === id);
  assert.ok(created?.persistent_id);
  const evidence = { version: caps.plugin.sketchup_version, first, second, first_document_id: old.document_id,
    second_document_id: now.document_id, stale_binding_rejected: rejection, second_group_pid: created.persistent_id };
  await fs.writeFile(path.join(root, 'document-switch.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  console.log(evidence);
}
