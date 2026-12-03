// Exercise the same service against a dedicated SKP opened in each desktop version.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SketchUpBridge } from '../src/bridge.mjs';
import { defaultStateDir } from '../src/paths.mjs';

const [directory, major] = process.argv.slice(2);
assert.ok(directory && /^(24|25|26|27)$/.test(major), 'Usage: node scripts/qa-desktop-host.mjs FIXTURE_DIRECTORY 24|25|26|27');
const root = await fs.realpath(directory);
assert.equal(defaultStateDir, path.join(root, 'state'));
const fixture = await fs.realpath(path.join(root, 'fixture.skp'));
const id = 'desktop-version-probe';
const bridge = new SketchUpBridge({
  agentContract: { rootDir: path.join(root, 'tasks') },
  sessionContract: { stateDir: path.join(root, 'sessions') },
  approval: { stateDir: path.join(root, 'approvals') },
  executionPolicy: { allowed_runtimes: ['queue'], allow_queue_mutation: true, allow_direct_expert_queue_mutation: true }
});
const opts = { runtime: 'queue', timeoutMs: 30000 };
const capabilities = (await bridge.get_capabilities(opts)).runtime;
assert.equal(capabilities.plugin.sketchup_version.split('.')[0], major);
assert.equal(capabilities.compatibility.ok, true, JSON.stringify(capabilities.compatibility.issues));
const write = async (operation) => bridge.withFreshQueueMutationAuthorization({ operation: 'build_model', timeoutMs: 30000 }, async authorized => {
  assert.equal((await authorized.get_model_info(opts)).source_path, fixture);
  return authorized.build_model({ ...opts, code: JSON.stringify({ version: 1, units: 'mm', operations: [operation] }) });
});
const inspect = async () => {
  const result = await bridge.inspect_model({ ...opts, includeSnapshot: true });
  assert.equal(result.model_info.source_path, fixture);
  return result.snapshot.groups.find(g => g.id === id);
};
assert.equal(await inspect(), undefined, 'Use a fresh fixture for this host.');
await write({ op: 'box', id, name: id, origin: [0, 0, 0], size: [100, 200, 300] });
const created = await inspect();
assert.ok(created?.persistent_id);
await write({ op: 'rename', id, new_name: 'Updated desktop probe' });
const renamed = await inspect();
assert.equal(renamed.persistent_id, created.persistent_id);
assert.equal(renamed.name, 'Updated desktop probe');
assert.equal(capabilities.native_procedures.api_available, major === '27');
const summary = { version: capabilities.plugin.sketchup_version, ruby: capabilities.plugin.ruby_version,
  fixture, persistent_id: renamed.persistent_id, name: renamed.name, native_procedures: capabilities.native_procedures.api_available };
await fs.writeFile(path.join(root, 'host-read-create-edit.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
console.log(summary);
