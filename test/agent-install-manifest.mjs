import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PRODUCT_VERSION } from '../src/version.mjs';
import { validateAgentInstallManifest } from '../scripts/validate-agent-install-manifest.mjs';

const draft = JSON.parse(await fs.readFile('release/agent-install.v1.template.json', 'utf8'));
const draftReport = await validateAgentInstallManifest(draft);
assert.equal(draftReport.ok, true, JSON.stringify(draftReport.errors));
assert.equal(draftReport.status, 'draft');
assert.deepEqual(draftReport.platforms, ['darwin-arm64-sketchup-2026', 'darwin-arm64-sketchup-2027']);

const requireRelease = { requireRelease: true };
assert.equal((await validateAgentInstallManifest(draft, requireRelease)).ok, false);
const premature = structuredClone(draft);
premature.status = 'release';
const { errors } = await validateAgentInstallManifest(premature, requireRelease);
for (const message of ['placeholder', 'Signing Portal', 'release_acceptance', 'native_create_edit_view_verified']) {
  assert.ok(errors.some(error => error.includes(message)), message);
}

// Synthetic records exercise the publication gate without claiming a host run.
const complete = JSON.parse(JSON.stringify(premature)
  .replaceAll('example.invalid', 'github.com')
  .replaceAll('example-owner', 'test-owner')
  .replaceAll('0'.repeat(64), 'a'.repeat(64))
  .replaceAll('0'.repeat(40), 'b'.repeat(40)));
complete.acceptance.release_acceptance = true;
for (const platform of complete.platforms) {
  platform.rbz.sketchup_officially_signed = true;
  const evidence = complete.acceptance.platforms.find(item => item.id === platform.id);
  for (const field of [`live_sketchup_${platform.sketchup_major}`, 'signed_rbz_loaded',
    'native_create_edit_view_verified', 'target_scope_verified', 'signed_payload_verified']) {
    evidence[field] = true;
  }
}
assert.deepEqual((await validateAgentInstallManifest(complete, requireRelease)).errors, []);
for (const entry of complete.acceptance.platforms) {
  for (const [key, value] of Object.entries(entry)) {
    if (value !== true) continue;
    const incomplete = structuredClone(complete);
    incomplete.acceptance.platforms.find(item => item.id === entry.id)[key] = false;
    assert.deepEqual((await validateAgentInstallManifest(incomplete, requireRelease)).errors,
      [`${entry.id}.${key} must be true`]);
  }
}
const wrongYear = structuredClone(complete);
wrongYear.platforms[1].sketchup_major = 2026;
assert.ok((await validateAgentInstallManifest(wrongYear)).errors.some(e => e.includes('year mapping')));
const differentPlugin = structuredClone(complete);
differentPlugin.platforms[1].rbz.sha256 = 'f'.repeat(64);
assert.ok((await validateAgentInstallManifest(differentPlugin)).errors.some(e => e.includes('same signed RBZ')));
const intel = structuredClone(draft);
intel.platforms[0].id = 'darwin-x64-sketchup-2026';
assert.equal((await validateAgentInstallManifest(intel)).ok, false);

for (const [policy, version] of [['workflow-v042-minimal.v1', '0.4.2'], ['assembly-v041-minimal.v1', '0.4.1'], ['timber-v040-minimal.v1', '0.4.0']]) {
  const historical = structuredClone(complete);
  historical.platforms.length = historical.acceptance.platforms.length = 1;
  historical.acceptance.validation_policy = policy;
  assert.ok((await validateAgentInstallManifest(historical)).errors.some(e => e.includes('limited to v' + version)));
  historical.product.version = version;
  historical.source.tag = 'v' + version;
  const mismatch = [`product.version must equal source version ${PRODUCT_VERSION}`, `source.tag must equal v${PRODUCT_VERSION}`];
  assert.deepEqual((await validateAgentInstallManifest(historical)).errors, mismatch);
  historical.acceptance.validation_policy = 'desktop-native.v1';
  assert.ok((await validateAgentInstallManifest(historical)).errors.some(e => e.includes('reserved for versions after 0.4.2')));
}
const legacy = structuredClone(complete);
legacy.platforms.length = legacy.acceptance.platforms.length = 1;
legacy.acceptance.validation_policy = 'legacy-full.v1';
assert.ok((await validateAgentInstallManifest(legacy)).errors.some(e => e.includes('save_close_reopen_verified')));
console.log('Draft, per-host release evidence, historical policy and shared RBZ bindings passed.');
